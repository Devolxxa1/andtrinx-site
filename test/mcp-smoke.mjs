// Live MCP smoke test — starts the real stdio MCP server, lists all five tools
// and calls the three Tracer tools through the official SDK client.
// (Sentinel's two tools are listed here; they were verified live on 26 Dec 2026
// with a separate SDK client run — see docs/05-sentinel.md §6.)
// Run with: npm run mcp:smoke
// Not part of `npm test` (which is fully offline).

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { verifyAttestation } from "../src/tracer/attest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, "..", "src", "mcp-server.mjs");

const MEMORIA = "0xc84b411cae3b86eec20e9699256be7c43b17bd35";
const DEMO_NATIVE_TX = "0xecaf9ed25764b84e123383458f738cb844d768b821d19c7b4ed090ece4ea4096";
const NATIVE_RECIPIENT = "0x1cbaf24d53fe930fce8eff149fa797d2611da149";

/** Extract the Trace JSON block appended after the "--- TRACE JSON" marker. */
function parseTraceFromResult(result) {
  assert.ok(!result.isError, `tool returned an error: ${JSON.stringify(result.content)}`);
  const text = result.content.find((c) => c.type === "text")?.text ?? "";
  const marker = "--- TRACE JSON";
  const at = text.indexOf(marker);
  assert.notEqual(at, -1, "expected a TRACE JSON block in the tool output");
  const jsonStart = text.indexOf("{", at);
  return JSON.parse(text.slice(jsonStart));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const t0 = Date.now();
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  cwd: join(here, ".."),
});
const client = new Client({ name: "andtrinx-mcp-smoke", version: "0.1.0" });

try {
  await client.connect(transport);

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "audit_burns",
    "inspect_token",
    "sentinel_token_check",
    "sentinel_wallet_approvals",
    "verify_transfer",
  ]);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
  console.log(`connected — tools: ${names.join(", ")} (all read-only)`);

  console.log("1/3 verify_transfer(native ETH) via MCP ...");
  const nativeResult = await client.callTool({
    name: "verify_transfer",
    arguments: { txHash: DEMO_NATIVE_TX, recipient: NATIVE_RECIPIENT, minAmount: "0.05" },
  });
  const nativeTrace = parseTraceFromResult(nativeResult);
  assert.equal(nativeTrace.task, "verify_native_transfer");
  assert.deepEqual(nativeTrace.summary, { confirmed: 4, failed: 0, unverifiable: 0, pending: 0 });
  assert.deepEqual(verifyAttestation(nativeTrace), { valid: true });
  console.log("   4/4 confirmed | attestation valid");

  console.log("2/3 inspect_token(MEMORIA) via MCP — live holder scan can take 15–40s ...");
  const inspectResult = await client.callTool({ name: "inspect_token", arguments: { address: MEMORIA } });
  const inspectTrace = parseTraceFromResult(inspectResult);
  assert.equal(inspectTrace.task, "inspect_token");
  assert.equal(inspectTrace.status, "completed");
  const byId = Object.fromEntries(inspectTrace.claims.map((c) => [c.id, c]));
  assert.equal(byId.contract_exists.status, "confirmed");
  assert.equal(byId.token_metadata.status, "confirmed");
  assert.equal(byId.liquidity_present.status, "confirmed");
  assert.equal(byId.lp_locked_pons.status, "confirmed");
  assert.ok(["confirmed", "failed", "unverifiable"].includes(byId.top10_concentration.status));
  assert.deepEqual(verifyAttestation(inspectTrace), { valid: true });
  console.log(
    `   ${inspectTrace.summary.confirmed} confirmed, ${inspectTrace.summary.failed} failed, ${inspectTrace.summary.unverifiable} unverifiable | ` +
      `top10: ${byId.top10_concentration.evidence?.top10Pct ?? byId.top10_concentration.status}% | attestation valid`
  );

  console.log("3/3 audit_burns(MEMORIA) via MCP — live burn scan can take 20–60s (longer under rate limiting) ...");
  await sleep(15_000); // let the public RPC rate-limit window recover after the holder scan
  let burnsTrace;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const burnsResult = await client.callTool({ name: "audit_burns", arguments: { address: MEMORIA } });
    burnsTrace = parseTraceFromResult(burnsResult);
    const scan = burnsTrace.claims.find((c) => c.id === "burn_history_scanned");
    if (scan.status === "confirmed") break;
    const rateLimited = /429|too many requests|backend endpoint|rate.?limit/i.test(scan.answer);
    if (!rateLimited || attempt === 3) break;
    console.log(`   burn scan was rate-limited by the public RPC (attempt ${attempt}/3); waiting 60s before retrying ...`);
    await sleep(60_000);
  }
  assert.equal(burnsTrace.task, "audit_burns");
  assert.equal(burnsTrace.agent.name, "Andtrinx Burn Tracer");
  assert.equal(burnsTrace.status, "completed");
  assert.equal(burnsTrace.summary.failed + burnsTrace.summary.unverifiable, 0);
  const burnedClaim = burnsTrace.claims.find((c) => c.id === "burned_supply");
  assert.equal(burnedClaim.status, "confirmed");
  assert.ok(BigInt(burnedClaim.evidence.burnedRaw) > 0n);
  assert.deepEqual(verifyAttestation(burnsTrace), { valid: true });
  console.log(
    `   ${burnsTrace.summary.confirmed} confirmed | burned: ${burnedClaim.evidence.burnedFormatted} ${burnedClaim.evidence.symbol} (${burnedClaim.evidence.burnedPct}%) | attestation valid`
  );

  console.log("invalid input via MCP ...");
  const badResult = await client.callTool({ name: "inspect_token", arguments: { address: "0x1234" } });
  assert.equal(badResult.isError, true);
  console.log("   rejected invalid address (isError: true)");

  console.log(`\nMCP SMOKE OK in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} finally {
  await client.close().catch(() => {});
}
