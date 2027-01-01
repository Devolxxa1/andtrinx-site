#!/usr/bin/env node
// Andtrinx Tracer CLI.
//   node src/cli.mjs inspect <token> [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs burns <token> [--min-share <pct>] [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs verify --tx <hash> [--to <address>] [--token <address>] [--min <amount>] [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs sentinel <token> [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs sentinel --wallet <address> --token <token> [--json] [--out file.json] [--no-sign]
//   node src/cli.mjs watch add token <address> [--label name]
//   node src/cli.mjs watch add wallet <wallet> --token <token> [--label name]
//   node src/cli.mjs watch list | remove <id> | run [--id id] [--webhook url] [--no-deliver] | alerts [--id id]
//   node src/cli.mjs verify-trace <file.json>

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { verifyAttestation } from "./tracer/attest.mjs";
import { auditBurns } from "./tracer/burns.mjs";
import { inspectToken } from "./tracer/inspect.mjs";
import { checkTokenSecurity, checkWalletApprovals } from "./tracer/sentinel.mjs";
import { renderTrace } from "./tracer/trace.mjs";
import { verifyTransfer } from "./tracer/verify.mjs";
import {
  DEFAULT_STORE_PATH,
  addWatch,
  findWatch,
  formatAlerts,
  formatRunReport,
  formatWatchList,
  loadStore,
  removeWatch,
  runWatches,
  saveStore,
  subjectOf,
} from "./tracer/watch.mjs";

const VALUE_FLAGS = new Set(["out", "tx", "to", "token", "min", "min-share", "wallet", "label", "store", "webhook", "id"]);
const BOOLEAN_FLAGS = new Set(["json", "no-sign", "help", "no-deliver"]);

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
  node src/cli.mjs watch add token <token-address> [--label name] [--store file.json]
  node src/cli.mjs watch add wallet <wallet-address> --token <token-address> [--label name] [--store file.json]
  node src/cli.mjs watch list | remove <watch-id> | alerts [--id watch-id] [--store file.json]
  node src/cli.mjs watch run [--id watch-id] [--webhook <url>] [--no-deliver] [--json] [--store file.json]
  node src/cli.mjs verify-trace <trace.json>

Examples:
  npm run trace
  node src/cli.mjs inspect 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --json
  npm run burns -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --min-share 1
  npm run sentinel -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35
  npm run sentinel -- --wallet 0x... --token 0xc84b411cae3b86eec20e9699256be7c43b17bd35
  node src/cli.mjs watch add token 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --label MEMORIA
  node src/cli.mjs watch run            (first run records the baseline; later runs alert on changes)
  SENTINEL_ALERT_WEBHOOK=https://... node src/cli.mjs watch run   (POSTs alert JSON to the webhook)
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

  if (command === "watch") {
    const sub = positionals[1];
    const storePath = flags.store || process.env.SENTINEL_WATCH_STORE || DEFAULT_STORE_PATH;
    const store = loadStore(storePath);

    if (sub === "add") {
      const kind = positionals[2];
      let input;
      if (kind === "token") {
        const address = positionals[3];
        if (!address) throw new Error("watch add token requires a token address");
        input = { kind: "token", address, label: flags.label };
      } else if (kind === "wallet") {
        const wallet = positionals[3];
        if (!wallet) throw new Error("watch add wallet requires a wallet address");
        if (!flags.token) throw new Error("watch add wallet requires --token <token-address>");
        input = { kind: "wallet", wallet, token: flags.token, label: flags.label };
      } else {
        throw new Error("watch add requires a kind: token or wallet");
      }
      const { watch, created } = addWatch(store, input);
      if (created) saveStore(storePath, store);
      if (flags.json) {
        console.log(JSON.stringify({ created, watch, store: storePath }, null, 2));
      } else if (created) {
        console.log(`Added watch ${watch.id} for ${subjectOf(watch)}${watch.label ? ` ("${watch.label}")` : ""}. Store: ${storePath}`);
        console.log("Run `node src/cli.mjs watch run` once to record the baseline; later runs alert on changes.");
      } else {
        console.log(`Already watching ${watch.id} (${subjectOf(watch)}).`);
      }
      return;
    }

    if (sub === "list") {
      console.log(flags.json ? JSON.stringify(store.watches, null, 2) : formatWatchList(store));
      return;
    }

    if (sub === "remove") {
      const id = positionals[2];
      if (!id) throw new Error("watch remove requires a watch id");
      const removed = removeWatch(store, id);
      if (!removed) throw new Error(`no watch with id: ${id}`);
      saveStore(storePath, store);
      console.log(flags.json ? JSON.stringify({ removed: removed.id }, null, 2) : `Removed watch ${removed.id} (${subjectOf(removed)}).`);
      return;
    }

    if (sub === "alerts") {
      const watchId = flags.id ?? null;
      if (watchId && !findWatch(store, watchId)) throw new Error(`no watch with id: ${watchId}`);
      const watches = watchId ? store.watches.filter((w) => w.id === watchId) : store.watches;
      console.log(flags.json ? JSON.stringify(watches.map((w) => ({ id: w.id, kind: w.kind, label: w.label || null, subject: subjectOf(w), alerts: w.alerts ?? [] })), null, 2) : formatAlerts(store, watchId));
      return;
    }

    if (sub === "run") {
      const webhookUrl = flags.webhook || process.env.SENTINEL_ALERT_WEBHOOK || "";
      const out = await runWatches(store, {
        id: flags.id ?? null,
        webhookUrl,
        deliver: !flags["no-deliver"],
      });
      saveStore(storePath, store);
      if (flags.json) {
        const results = out.results.map(({ trace, alert, ...rest }) => ({
          ...rest,
          traceId: rest.traceId ?? trace?.traceId ?? null,
          alert: alert ? { id: alert.id, at: alert.at, changes: alert.changes } : null,
        }));
        console.log(JSON.stringify({ results, delivery: out.delivery }, null, 2));
      } else {
        console.log(formatRunReport(out));
      }
      if (out.results.some((r) => !r.ok)) process.exitCode = 1;
      return;
    }

    throw new Error(`unknown watch command: ${sub ?? "(none)"} (use add, list, remove, run, alerts)`);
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
