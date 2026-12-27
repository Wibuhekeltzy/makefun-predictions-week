// Calm Favorite Carry — live tick bot for predicted-predictions-week-01.
//
// Strategy (MPPM gamma=10 punishes variance, so this book is boring on
// purpose): keep most equity in cash and buy near-certain favorites —
// binary contracts asked at 0.90–0.97 on liquid Polymarket markets that
// resolve within about ten days — in $200–$400 tranches spread over many
// unrelated markets. Favorites win slightly more often than their price
// implies (the favorite–longshot bias), and diversification plus a hard
// exposure cap keep any single upset a small, survivable dent. Positions
// are sold early at >= 0.988 (bank the carry, redeploy) or cut if the mark
// falls 0.12 below cost (the thesis broke; truncate the left tail).
//
// One run = one tick. Every race order is tagged mf1.<commit8>.<n> with a
// counter persisted in BOT_STATE before each order is sent, so a crashed
// or restarted tick never reuses a client_order_id. A symbol with a resting
// open order is skipped, so ticks never stack duplicates.
//
// Env (never commit keys): CT_API_KEY, RACE_COMMIT8; optional BOT_STATE,
// PREDICTED_API_URL / CT_API_URL, DRY_RUN=1 (scan and report, no orders).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const API = (process.env.PREDICTED_API_URL || process.env.CT_API_URL
  || "https://api.predicted.gg").replace(/\/+$/, "");
const GAMMA = "https://gamma-api.polymarket.com";
const CLOB = "https://clob.polymarket.com";
const DAY = 86_400_000;

// Risk budget: at most 12% of equity in contracts (competition cap for one
// order is 25%; our whole book stays well under that), at most ~0.9% in any
// single market, tranches of 0.3% of equity clamped to $200–$400.
const MAX_EXPOSURE_FRAC = 0.12;
const MAX_MARKET_USD = 900;
const MAX_BUYS_PER_TICK = 12;
const ASK_MIN = 0.90;
const ASK_MAX = 0.99; // tier A 0.90–0.97 first, then 0.97–0.99 near-certain carry
const MAX_SPREAD = 0.025;
const MIN_VOLUME_24H = 20_000;
const MIN_LIQUIDITY = 5_000;
const END_MIN_MS = 12 * 3_600_000;   // not resolving in the next 12 hours
const END_MAX_MS = 10 * DAY;         // resolves soon enough to pay in-window
const TAKE_PROFIT = 0.988;
const STOP_DROP = 0.12;

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}
const KEY = need("CT_API_KEY");
const COMMIT8 = need("RACE_COMMIT8").toLowerCase();
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error("RACE_COMMIT8 must be 8 hex chars");
const DRY = process.env.DRY_RUN === "1";
const STATE_PATH = process.env.BOT_STATE?.trim()
  || join(homedir(), ".config/predicted/predictions-week-bot-state.json");

function loadState() {
  try { return JSON.parse(readFileSync(STATE_PATH, "utf8")); }
  catch { return { counter: 0, ticks: 0, orders: [] }; }
}
function saveState(state) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 1) + "\n", { mode: 0o600 });
}

async function getJson(url, headers = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json", ...headers },
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 300)}`);
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}
const apiGet = (path) => getJson(API + path, { authorization: `Bearer ${KEY}` });

async function placeOrder(state, order) {
  state.counter += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.counter}`;
  saveState(state); // persist the counter before sending: never reuse an id
  const res = await fetch(`${API}/v1/orders`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: "prediction",
      time_in_force: "gtc", ...order }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`order ${order.symbol} HTTP ${res.status}: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  const record = { id: clientOrderId, symbol: order.symbol, side: order.side,
    qty: order.qty ?? null, limit_price: order.limit_price ?? null,
    status: accepted.order?.status ?? "accepted",
    filled_qty: accepted.order?.filled_qty ?? null, at: new Date().toISOString() };
  state.orders.push(record);
  saveState(state);
  return record;
}

// predicted.gg names a contract <SLUG>_YES.POLYMARKET / <SLUG>_NO.POLYMARKET,
// truncating long slugs with an 8-hex hash of "<slug>:<token id>".
function contractSymbol(slug, side, token) {
  const suffix = `_${side}.POLYMARKET`;
  let name = slug.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const room = 64 - suffix.length;
  if (name.length > room) {
    const hash = createHash("sha256").update(`${name}:${token}`).digest("hex")
      .slice(0, 8).toUpperCase();
    name = `${name.slice(0, room - 9).replace(/_+$/, "")}_${hash}`;
  }
  return name + suffix;
}

async function listInstruments() {
  const bySymbol = new Map();
  let cursor = "";
  do {
    const page = await apiGet("/v1/instruments?asset_class=prediction"
      + `&resolution_status=open&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    for (const item of page.items ?? []) {
      if (item.tradable && !item.close_only && item.symbol.endsWith(".POLYMARKET")) {
        bySymbol.set(item.symbol, item);
      }
    }
    cursor = page.has_more ? page.next_cursor : "";
  } while (cursor);
  return bySymbol;
}

const asList = (v) => (Array.isArray(v) ? v : JSON.parse(v || "[]"));

async function scanCandidates(instruments) {
  console.error(`scan: ${instruments.size} instruments`);
  const now = Date.now();
  const found = [];
  for (let offset = 0; offset < 300 && found.length < instruments.size; offset += 100) {
    const markets = await getJson(`${GAMMA}/markets?active=true&closed=false`
      + `&order=volume24hr&ascending=false&limit=100&offset=${offset}`);
    for (const m of markets) {
      const tokens = asList(m.clobTokenIds);
      const endsAt = Date.parse(m.endDate ?? "");
      if (!m.slug || tokens.length !== 2 || m.acceptingOrders === false) continue;
      if (!(endsAt > now + END_MIN_MS && endsAt < now + END_MAX_MS)) continue;
      if ((Number(m.volume24hr) || 0) < MIN_VOLUME_24H) continue;
      if ((Number(m.liquidityNum ?? m.liquidity) || 0) < MIN_LIQUIDITY) continue;
      const prices = asList(m.outcomePrices).map(Number);
      for (const [i, side] of ["YES", "NO"].entries()) {
        // Cheap pre-filter on Gamma's indicative price; the book decides.
        if (!(prices[i] >= ASK_MIN - 0.03 && prices[i] <= ASK_MAX + 0.02)) continue;
        const symbol = contractSymbol(m.slug, side, tokens[i]);
        const instrument = instruments.get(symbol);
        if (instrument) {
          found.push({ symbol, slug: m.slug, side, token: tokens[i], endsAt,
            volume: Number(m.volume24hr) || 0, instrument });
        }
      }
    }
    if (markets.length < 100) break;
  }
  console.error(`scan: ${found.length} pre-filtered, fetching books`);
  // One order-book call for every candidate token.
  const books = new Map();
  for (let i = 0; i < found.length; i += 100) {
    const batch = found.slice(i, i + 100);
    let docs = null;
    for (let attempt = 0; attempt < 3 && !docs; attempt++) {
      try {
        const res = await fetch(`${CLOB}/books`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(batch.map((c) => ({ token_id: c.token }))),
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`clob books HTTP ${res.status}`);
        docs = await res.json();
      } catch (err) {
        if (attempt === 2) throw err;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    for (const doc of docs) {
      const bids = (doc.bids ?? []).map((l) => Number(l.price)).filter(Number.isFinite);
      const asks = (doc.asks ?? []).map((l) => Number(l.price)).filter(Number.isFinite);
      if (bids.length && asks.length) {
        books.set(doc.asset_id, { bid: Math.max(...bids), ask: Math.min(...asks) });
      }
    }
  }
  return found
    .map((c) => ({ ...c, ...(books.get(c.token) ?? {}) }))
    .filter((c) => c.ask >= ASK_MIN && c.ask <= ASK_MAX && c.ask - c.bid <= MAX_SPREAD)
    // Tier A (0.90–0.97) before near-certain carry (0.97–0.99); inside a
    // tier prefer liquid, soon-resolving favorites.
    .sort((a, b) => ((a.ask > 0.97) - (b.ask > 0.97))
      || (Math.log10(b.volume) - Math.log10(a.volume))
      || (a.endsAt - b.endsAt));
}

async function main() {
  const state = loadState();
  state.ticks += 1;
  console.error("tick: account/positions/orders");
  const [account, posList, openList] = await Promise.all([
    apiGet("/v1/account"),
    apiGet("/v1/positions"),
    apiGet("/v1/orders?status=open&limit=500"),
  ]);
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error("account equity unavailable");
  const positions = (posList.items ?? []).filter((p) => Number(p.qty) > 0);
  const held = new Map(positions.map((p) => [p.symbol, p]));
  const resting = new Set((openList.items ?? []).map((o) => o.symbol));
  let exposure = positions.reduce(
    (sum, p) => sum + Math.abs(Number(p.market_value ?? p.cost_basis ?? 0)), 0);
  const summary = { equity, cash: Number(account.cash), positions: positions.length,
    exposure: Math.round(exposure), resting: [...resting], exits: [], buys: [],
    candidates: 0, dry_run: DRY };

  // Exits first: bank near-certain winners, cut broken theses.
  for (const p of positions) {
    if (p.asset_class !== "prediction" || resting.has(p.symbol)) continue;
    const mark = Number(p.mark_price);
    const cost = Number(p.avg_cost);
    if (!Number.isFinite(mark)) continue;
    if (mark < TAKE_PROFIT && mark > cost - STOP_DROP) continue;
    const why = mark >= TAKE_PROFIT ? "take-profit" : "stop";
    if (DRY) { summary.exits.push({ symbol: p.symbol, why, mark, dry: true }); continue; }
    const rec = await placeOrder(state, { symbol: p.symbol, side: "sell",
      type: "market", qty: String(p.qty) });
    summary.exits.push({ ...rec, why, mark });
    exposure -= Math.abs(Number(p.market_value ?? 0));
    held.delete(p.symbol);
  }

  const instruments = await listInstruments();
  const candidates = await scanCandidates(instruments);
  summary.candidates = candidates.length;
  const tranche = Math.min(400, Math.max(200, equity * 0.003));
  const exposureCap = equity * MAX_EXPOSURE_FRAC;
  const seenSlugs = new Set([...held.keys()].map((s) => s.replace(/_(YES|NO)\.POLYMARKET$/, "")));
  // Correlated clusters (several Cuba / Iran / Bitcoin questions can all
  // break the same way): at most two fresh buys per theme per tick.
  const THEMES = ["cuba", "iran", "bitcoin", "ceasefire", "fed-", "ai-model", "french"];
  const themeOf = (slug) => THEMES.find((t) => slug.includes(t)) ?? slug;
  const themeBuys = new Map();

  for (const c of candidates) {
    if (summary.buys.length >= MAX_BUYS_PER_TICK) break;
    if (exposure + tranche > exposureCap) break;
    const slugKey = c.symbol.replace(/_(YES|NO)\.POLYMARKET$/, "");
    if (seenSlugs.has(slugKey) && !held.has(c.symbol)) continue; // one side per market
    if (resting.has(c.symbol)) continue;                          // never stack duplicates
    const heldValue = Math.abs(Number(held.get(c.symbol)?.market_value ?? 0));
    if (heldValue + tranche > MAX_MARKET_USD) continue;           // per-market cap
    const themeCap = themeOf(c.slug) === "ai-model" ? 1 : 2;
    if ((themeBuys.get(themeOf(c.slug)) ?? 0) >= themeCap) continue; // theme cap
    const inc = Number(c.instrument.price_increment) || 0.001;
    const limit = Math.min(0.995, Math.ceil((c.ask + inc / 2) / inc) * inc);
    const qty = Math.floor((tranche / limit) * 100) / 100;
    if (qty < Number(c.instrument.min_qty || 5)) continue;
    const plan = { symbol: c.symbol, ask: c.ask, bid: c.bid, limit: +limit.toFixed(4),
      qty, ends: new Date(c.endsAt).toISOString(), volume24h: Math.round(c.volume) };
    if (DRY) { summary.buys.push({ ...plan, dry: true }); }
    else {
      try {
        const rec = await placeOrder(state, { symbol: c.symbol, side: "buy",
          type: "limit", qty: qty.toFixed(2), limit_price: limit.toFixed(4) });
        summary.buys.push({ ...plan, ...rec });
      } catch (err) {
        summary.buys.push({ ...plan, error: err.message });
        continue;
      }
    }
    exposure += tranche;
    seenSlugs.add(slugKey);
    themeBuys.set(themeOf(c.slug), (themeBuys.get(themeOf(c.slug)) ?? 0) + 1);
  }
  summary.exposure_after = Math.round(exposure);
  summary.counter = state.counter;
  saveState(state);
  console.log(JSON.stringify(summary, null, 1));
}

main().catch((err) => { console.error(err.message); process.exit(1); });
