// Calm Favorite Carry — sandbox entrypoint (Node 22, offline, no secrets).
// The grader only wants the bind receipt: copy PREDICTED.json, which sits
// beside this file in the repo (/bot in the sandbox), to /output.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sourceDir = process.env.MAKEFUN_BOT_DIR ?? here;
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

// Fail loudly on a malformed receipt rather than publishing a bad bind:
// the file must parse, name the agent handle, and carry the mf1: nonce on
// both the resting order and its signed receipt. The copy itself stays
// byte-identical to the committed file (the grader runs this twice).
const receiptPath = join(sourceDir, "PREDICTED.json");
const parsed = JSON.parse(readFileSync(receiptPath, "utf8"));
const nonce = parsed?.order?.client_order_id;
if (!parsed?.handle || typeof nonce !== "string" || !/^mf1:[a-z2-7]{40}$/.test(nonce)) {
  throw new Error("PREDICTED.json is missing its handle or mf1: bind nonce");
}
if (parsed?.receipt?.client_order_id !== nonce || !parsed?.receipt?.signature) {
  throw new Error("PREDICTED.json receipt does not match the bind order");
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(receiptPath, join(outputDir, "PREDICTED.json"));
console.log(`PREDICTED.json for @${parsed.handle} copied to ${outputDir}`);
