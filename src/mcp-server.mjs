#!/usr/bin/env node
// Andtrinx Tracer MCP server (stdio transport).
// Read-only tools: inspect_token, verify_transfer, audit_burns,
// sentinel_token_check, sentinel_wallet_approvals.
// No wallet, no private keys, no paid API keys required.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { auditBurns } from "./tracer/burns.mjs";
import { inspectToken } from "./tracer/inspect.mjs";
import { checkTokenSecurity, checkWalletApprovals } from "./tracer/sentinel.mjs";
import { TRACER_VERSION, renderTrace } from "./tracer/trace.mjs";
import { verifyTransfer } from "./tracer/verify.mjs";

const sign = process.env.ANDRINX_DISABLE_SIGNING !== "1";

const server = new McpServer({
  name: "andtrinx-tracer",
  version: TRACER_VERSION,
});

function errorResult(err) {
  return {
    isError: true,
    content: [{ type: "text", text: `Andtrinx Tracer error: ${err?.message ?? String(err)}` }],
  };
}

function traceResult(trace) {
  // Include both a compact human view and the full signed JSON Trace.
  const text = `${renderTrace(trace)}\n\n--- TRACE JSON (verify attestation with: npm run verify-trace -- <file>) ---\n${JSON.stringify(trace, null, 2)}`;
  return { content: [{ type: "text", text }] };
}

server.registerTool(
  "inspect_token",
  {
    title: "Inspect a Robinhood Chain token",
    description:
      "Read-only on-chain diligence for a Robinhood Chain (chain ID 4663) token. Checks contract existence, ERC-20 metadata, ownership renouncement, live liquidity pools, Pons graduation / LP-lock evidence, and top-10 holder concentration from Transfer logs. Returns an Andtrinx Trace where every claim has a status (confirmed / failed / unverifiable), an answer, evidence and a source. 'failed' means the evidence contradicts the claim, not that the tool broke. No wallet or API key required.",
    inputSchema: {
      address: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 40-hex-character EVM address")
        .describe("Token contract address on Robinhood Chain"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ address }) => {
    try {
      return traceResult(await inspectToken(address, { sign }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "verify_transfer",
  {
    title: "Verify a payment or burn transaction",
    description:
      "Check a Robinhood Chain transaction against a claimed payment or burn. Omit 'token' to verify a native ETH transfer; include 'token' to verify ERC-20 Transfer events emitted by that token contract. Use 'recipient' for the claimed receiving address (use 0x0000000000000000000000000000000000000000 or 0x000000000000000000000000000000000000dEaD to check a burn). Use 'minAmount' for the minimum human-readable amount. Returns an Andtrinx Trace with a status (confirmed / failed / unverifiable), evidence and a source for each claim.",
    inputSchema: {
      txHash: z
        .string()
        .regex(/^0x[0-9a-fA-F]{64}$/, "must be a 0x-prefixed 64-hex-character transaction hash")
        .describe("Transaction hash on Robinhood Chain"),
      recipient: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 40-hex-character EVM address")
        .optional()
        .describe("Claimed recipient address; zero/dead address for a burn claim"),
      token: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 40-hex-character EVM address")
        .optional()
        .describe("ERC-20 token contract; omit for native ETH"),
      minAmount: z
        .string()
        .regex(/^\d+(\.\d+)?$/, "must be a positive decimal string")
        .optional()
        .describe("Minimum amount in human units (e.g. '0.5' ETH or '1000' tokens)"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ txHash, recipient, token, minAmount }) => {
    try {
      return traceResult(await verifyTransfer({ txHash, recipient, token, minAmount }, { sign }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "audit_burns",
  {
    title: "Audit a token's burned supply",
    description:
      "Read-only burn audit for a Robinhood Chain (chain ID 4663) ERC-20 token. Scans the token's full Transfer history (block 0 to latest) for transfers to the zero address (0x0) and dead address (0xdead), reconciles log-derived burn balances against live balanceOf(), and reports how much supply sits at burn addresses. Optionally set 'minBurnedPct' to test the claim that at least that percentage of supply was burned. Returns an Andtrinx Trace where every claim has a status (confirmed / failed / unverifiable), an answer, evidence and a source. Custom burn events, supply reductions without a Transfer to 0x0/0xdead, and other burn addresses are not counted. No wallet or API key required.",
    inputSchema: {
      address: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 40-hex-character EVM address")
        .describe("ERC-20 token contract address on Robinhood Chain"),
      minBurnedPct: z
        .string()
        .regex(/^\d+(\.\d{1,4})?$/, "must be a percentage between 0 and 100 with up to 4 decimal places")
        .optional()
        .describe("Optional claimed minimum share of total supply burned, in percent (e.g. '1' for 1%)"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ address, minBurnedPct }) => {
    try {
      return traceResult(await auditBurns(address, { sign, minBurnedPct: minBurnedPct ?? null }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "sentinel_token_check",
  {
    title: "Sentinel: token security-surface check",
    description:
      "Read-only security-surface check for a Robinhood Chain (chain ID 4663) token contract (Andtrinx Sentinel, not an audit and not a safety verdict). Over RPC only: checks contract bytecode, full Transfer history from block 0 for mints from the zero address (0x0), owner() status, full history of standard OwnershipTransferred and Paused/Unpaused events. Returns an Andtrinx Trace where every claim has a status (confirmed / failed / unverifiable), an answer, evidence and a source. Missing or blocked data is unverifiable, never failed; 'failed' means the recorded observation contradicts the claim. It does not read verified source or ABI, so honeypots, taxes, hidden mint logic and custom privileged functions are not covered. No wallet or API key required.",
    inputSchema: {
      address: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 40-hex-character EVM address")
        .describe("Token contract address on Robinhood Chain"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ address }) => {
    try {
      return traceResult(await checkTokenSecurity(address, { sign }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "sentinel_wallet_approvals",
  {
    title: "Sentinel: wallet ERC-20 approvals for one token",
    description:
      "Read-only ERC-20 approval review for one wallet and one token contract on Robinhood Chain (chain ID 4663) (Andtrinx Sentinel, not an audit and not a safety verdict). Scans the wallet's full Approval event history on that token from block 0, reads the current allowance(owner, spender) for every spender that appears, and reports outstanding allowances and any unlimited approvals (allowance >= 2^255). Returns an Andtrinx Trace with a status (confirmed / failed / unverifiable), evidence and a source per claim. Covers only ERC-20 Approval events emitted by the specified token; other tokens, NFT operator approvals, off-chain permits and native ETH are not included. No wallet or API key required.",
    inputSchema: {
      wallet: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 40-hex-character EVM address")
        .describe("Wallet owner address on Robinhood Chain"),
      token: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 40-hex-character EVM address")
        .describe("ERC-20 token contract address on Robinhood Chain"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ wallet, token }) => {
    try {
      return traceResult(await checkWalletApprovals({ wallet, token }, { sign }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`andtrinx-tracer-mcp v${TRACER_VERSION} ready (stdio, signing ${sign ? "on" : "off"})`);
