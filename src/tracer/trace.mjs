// Andtrinx Trace model.
// A Trace is the unit of output: a task, a set of claims, and for every claim a status,
// an answer, its evidence and the source it came from.
//
// Status semantics (non-negotiable):
//   planned      - the check is defined but has not run
//   attempted    - the check ran but has no terminal observation yet
//   confirmed    - the claim is backed by the recorded observation
//   failed       - the claim was tested and the observation contradicts it
//   unverifiable - the check could not be performed or the observation cannot settle the claim
//
// A Trace is "completed" only when no claim is left in planned/attempted.

import { randomUUID } from "node:crypto";
import { ROBINHOOD_CHAIN } from "../chain.mjs";

export const TRACE_SCHEMA = "andtrinx.trace/v0.1";
export const TRACER_VERSION = "0.1.0";

export const STATUSES = Object.freeze([
  "planned",
  "attempted",
  "confirmed",
  "failed",
  "unverifiable",
]);

// Ecosystem-level proof statuses (docs/03-roadmap.md §4) and how the v0.1 Trace
// vocabulary expresses them. `UNAVAILABLE` has no separate v0.1 status: a source
// or check that could not be reached is recorded as `unverifiable` with the error
// in the claim's answer/evidence, so it is never mistaken for `failed` (which
// means the evidence contradicts the claim). Splitting `UNAVAILABLE` into its own
// status is a future schema change, not part of v0.1.
export const PROOF_STATUS = Object.freeze({
  VERIFIED: "confirmed",
  FAILED: "failed",
  UNVERIFIED: "unverifiable",
  UNAVAILABLE: "unverifiable",
});

const TERMINAL = new Set(["confirmed", "failed", "unverifiable"]);

export function createTrace({ task, subject, subjectType = "unknown", agent = null }) {
  return {
    traceId: randomUUID(),
    schema: TRACE_SCHEMA,
    task,
    subject,
    subjectType,
    chain: {
      name: ROBINHOOD_CHAIN.name,
      chainId: ROBINHOOD_CHAIN.chainId,
      explorer: ROBINHOOD_CHAIN.explorer,
    },
    agent: agent ?? { name: "Andtrinx Tracer", version: TRACER_VERSION },
    createdAt: new Date().toISOString(),
    status: "planned",
    summary: { confirmed: 0, failed: 0, unverifiable: 0, pending: 0 },
    claims: [],
    limitations: [],
  };
}

/**
 * Add one claim to a Trace.
 * Every claim must carry: question, status, answer, source, retrievedAt.
 * Evidence is optional but required in practice for anything confirmed/failed.
 */
export function addClaim(trace, { id, question, status, answer, evidence = null, source, retrievedAt }) {
  if (!STATUSES.includes(status)) throw new Error(`invalid claim status: ${status}`);
  if (!id || !question || typeof answer !== "string" || !answer.trim()) {
    throw new Error("claim requires id, question and a non-empty answer");
  }
  if (!source || !source.name) throw new Error(`claim ${id} requires a source`);
  const claim = {
    id,
    question,
    status,
    answer,
    evidence,
    source,
    retrievedAt: retrievedAt ?? new Date().toISOString(),
  };
  trace.claims.push(claim);
  return claim;
}

export function addLimitation(trace, text) {
  trace.limitations.push(text);
  return trace;
}

/**
 * Finalize a Trace: compute summary counts and the overall status.
 * Any claim still planned/attempted keeps the Trace "in_progress".
 */
export function finalizeTrace(trace) {
  const summary = { confirmed: 0, failed: 0, unverifiable: 0, pending: 0 };
  for (const claim of trace.claims) {
    if (claim.status === "confirmed") summary.confirmed++;
    else if (claim.status === "failed") summary.failed++;
    else if (claim.status === "unverifiable") summary.unverifiable++;
    else summary.pending++;
  }
  trace.summary = summary;
  trace.status = summary.pending === 0 && trace.claims.length > 0 ? "completed" : "in_progress";
  trace.finalizedAt = new Date().toISOString();
  return trace;
}

export function isTerminal(status) {
  return TERMINAL.has(status);
}

/** Compact, human-readable rendering for CLI use. */
export function renderTrace(trace) {
  const icon = { confirmed: "✓", failed: "✗", unverifiable: "?", planned: "·", attempted: "…" };
  const lines = [];
  lines.push(`ANDTRINX TRACE  ${trace.traceId}`);
  lines.push(`task: ${trace.task}   subject: ${trace.subject}`);
  lines.push(`chain: ${trace.chain.name} (${trace.chain.chainId})   agent: ${trace.agent.name} v${trace.agent.version}`);
  lines.push(`created: ${trace.createdAt}   status: ${trace.status}`);
  lines.push(
    `summary: ${trace.summary.confirmed} confirmed · ${trace.summary.failed} failed · ${trace.summary.unverifiable} unverifiable · ${trace.summary.pending} pending`
  );
  if (trace.attestation) {
    const a = trace.attestation;
    lines.push(`attestation: ${a.algorithm} ${a.signature.slice(0, 16)}… key ${a.signer.keyFingerprint.slice(0, 16)}… (${a.signer.keySource})`);
    lines.push(`             ${a.signer.identity}`);
  } else {
    lines.push("attestation: none (unsigned trace)");
  }
  lines.push("");
  lines.push("Status applies to each claim below: confirmed = evidence supports it, failed = evidence contradicts it,");
  lines.push("unverifiable = the check could not settle it. A failed claim is not a tool error.");
  lines.push("");
  for (const c of trace.claims) {
    lines.push(`${icon[c.status] ?? "·"} [${c.status}] ${c.id}`);
    lines.push(`    Q: ${c.question}`);
    lines.push(`    A: ${c.answer}`);
    lines.push(`    source: ${c.source.name}${c.source.url ? " — " + c.source.url : ""} @ ${c.retrievedAt}`);
  }
  if (trace.limitations.length) {
    lines.push("");
    lines.push("limitations:");
    for (const l of trace.limitations) lines.push(`  - ${l}`);
  }
  return lines.join("\n");
}
