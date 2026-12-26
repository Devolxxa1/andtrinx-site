#!/usr/bin/env node
// Andtrinx Tracer CLI.
//   node src/cli.mjs inspect <token> [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs burns <token> [--min-share <pct>] [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs verify --tx <hash> [--to <address>] [--token <address>] [--min <amount>] [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs sentinel <token> [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs sentinel --wallet <address> --token <token> [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs verify-trace <file.json>

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { verifyAttestation } from "./tracer/attest.mjs";
import { auditBurns } from "./tracer/burns.mjs";
import { inspectToken } from "./tracer/inspect.mjs";
import { checkTokenSecurity, checkWalletApprovals } from "./tracer/sentinel.mjs";
import { renderTrace } from "./tracer/trace.mjs";
import { verifyTransfer } from "./tracer/verify.mjs";

const VALUE_FLAGS = new Set(["out", "tx", "to", "token", "min", "min-share", "wallet"]);
const BOOLEAN_FLAGS = new Set(["json", "no-sign", "help"]);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
    } else if (VALUE_FLAGS.has(key)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`--${key} requires a value`);
      flags[key] = value;
      i++;
    } else {
      throw new Error(`unknown option: ${arg}`);
    }
  }
  return { positionals, flags };
}

function writeOut(path, trace) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(trace, null, 2) + "\n", "utf8");
}

function usage() {
  return `Andtrinx Tracer v0.1

Usage:
  node src/cli.mjs inspect <token-address> [--json] [--out trace.json] [--no-sign]
  node src/cli.mjs burns <token-address> [--min-share <pct>] [--json] [--out trace.json] [--no-sign]
  node src/cli.mjs verify --tx <hash> [--to <address>] [--token <address>] [--min <amount>] [--json] [--out trace.json] [--no-sign]
  node src/cli.mjs sentinel <token-address> [--json] [--out trace.json] [--no-sign]
  node src/cli.mjs sentinel --wallet <wallet-address> --token <token-address> [--json] [--out trace.json] [--no-sign]
  node src/cli.mjs verify-trace <trace.json>

Examples:
  npm run trace
  node src/cli.mjs inspect 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --json
  npm run burns -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --min-share 1
  npm run sentinel -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35
  npm run sentinel -- --wallet 0x... --token 0xc84b411cae3b86eec20e9699256be7c43b17bd35
  node src/cli.mjs verify --tx 0x... --token 0x... --to 0x... --min 100
  node src/cli.mjs verify --tx 0x... --to 0x... --min 0.01

Statuses: confirmed = evidence supports the claim; failed = evidence contradicts it;
unverifiable = the check could not settle it. A failed claim is not a tool error.`;
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const command = positionals[0];

  if (!command || flags.help || command === "help") {
    console.log(usage());
    return;
  }

  if (command === "inspect") {
    const address = positionals[1];
    if (!address) throw new Error("inspect requires a token address");
    const trace = await inspectToken(address, { sign: !flags["no-sign"] });
    if (flags.out) writeOut(flags.out, trace);
    console.log(flags.json ? JSON.stringify(trace, null, 2) : renderTrace(trace));
    if (flags.out && !flags.json) console.log(`\nSaved JSON Trace: ${flags.out}`);
    return;
  }

  if (command === "burns") {
    const address = positionals[1];
    if (!address) throw new Error("burns requires a token address");
    const trace = await auditBurns(address, { sign: !flags["no-sign"], minBurnedPct: flags["min-share"] ?? null });
    if (flags.out) writeOut(flags.out, trace);
    console.log(flags.json ? JSON.stringify(trace, null, 2) : renderTrace(trace));
    if (flags.out && !flags.json) console.log(`\nSaved JSON Trace: ${flags.out}`);
    return;
  }

  if (command === "verify") {
    if (!flags.tx) throw new Error("verify requires --tx <hash>");
    const trace = await verifyTransfer(
      { txHash: flags.tx, recipient: flags.to, token: flags.token, minAmount: flags.min },
      { sign: !flags["no-sign"] }
    );
    if (flags.out) writeOut(flags.out, trace);
    console.log(flags.json ? JSON.stringify(trace, null, 2) : renderTrace(trace));
    if (flags.out && !flags.json) console.log(`\nSaved JSON Trace: ${flags.out}`);
    return;
  }

  if (command === "sentinel") {
    let trace;
    if (flags.wallet) {
      if (!flags.token) throw new Error("sentinel --wallet requires --token <token-address>");
      trace = await checkWalletApprovals(
        { wallet: flags.wallet, token: flags.token },
        { sign: !flags["no-sign"] }
      );
    } else {
      const address = positionals[1];
      if (!address) throw new Error("sentinel requires a token address (or --wallet <address> --token <address>)");
      trace = await checkTokenSecurity(address, { sign: !flags["no-sign"] });
    }
    if (flags.out) writeOut(flags.out, trace);
    console.log(flags.json ? JSON.stringify(trace, null, 2) : renderTrace(trace));
    if (flags.out && !flags.json) console.log(`\nSaved JSON Trace: ${flags.out}`);
    return;
  }

  if (command === "verify-trace") {
    const file = positionals[1];
    if (!file) throw new Error("verify-trace requires a path to a Trace JSON file");
    const trace = JSON.parse(readFileSync(file, "utf8"));
    const result = verifyAttestation(trace);
    if (result.valid) {
      console.log(`VALID — attestation verified for trace ${trace.traceId ?? "(no traceId)"}`);
      console.log(`signer key fingerprint: ${trace.attestation.signer.keyFingerprint}`);
      console.log(`identity: ${trace.attestation.signer.identity}`);
    } else {
      console.log(`INVALID — ${result.reason}`);
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`unknown command: ${command}`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
