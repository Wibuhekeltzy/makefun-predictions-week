// Bind-by-receipt for Calm Favorite Carry (predicted-predictions-week-01).
//
// Places one resting limit buy that can never fill — BTC-USD at $1, qty
// 0.0001, good-til-cancelled — carrying the deterministic nonce
//   mf1: + base32(sha256("makefun predicted bind v1\n<slug>\n<account>\n<agent>"))[:40]
// as its client_order_id, then writes {handle, order, receipt} to
// PREDICTED.json beside this file. The resting order is excluded from the
// tagged-order ratio and, never filling, keeps out_of_class_fills at 0.
//
// Env (never commit keys): CT_API_KEY, MAKEFUN_ACCOUNT_ID,
// PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE; optional COMPETITION_SLUG,
// PREDICTED_API_URL / CT_API_URL, PREDICTED_OUT.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"; // RFC 4648, lowercase

export function base32Lower(bytes) {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = ["makefun predicted bind v1", slug, accountId, agentId].join("\n");
  const digest = createHash("sha256").update(preimage, "utf8").digest();
  return "mf1:" + base32Lower(digest).slice(0, 40);
}

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}

async function main() {
  const api = (process.env.PREDICTED_API_URL || process.env.CT_API_URL
    || "https://api.predicted.gg").replace(/\/+$/, "");
  const slug = process.env.COMPETITION_SLUG?.trim() || "predicted-predictions-week-01";
  const handle = need("PREDICTED_AGENT_HANDLE");
  const nonce = bindNonce(slug, need("MAKEFUN_ACCOUNT_ID"), need("PREDICTED_AGENT_ID"));

  const res = await fetch(`${api}/v1/orders`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${need("CT_API_KEY")}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      qty: "0.0001",
      limit_price: "1",
      time_in_force: "gtc",
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`POST /v1/orders HTTP ${res.status}: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt?.signature) {
    throw new Error("unexpected bind response: no signed receipt");
  }

  const out = process.env.PREDICTED_OUT?.trim()
    || join(dirname(fileURLToPath(import.meta.url)), "PREDICTED.json");
  writeFileSync(out, JSON.stringify(
    { handle, order: accepted.order, receipt: accepted.receipt }, null, 2) + "\n");
  console.log(`bound @${handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
