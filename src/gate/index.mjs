/**
 * The gate: the only thing in this system allowed to say "done".
 *
 * It runs measurable checks, prints them as text an agent can read, writes a
 * machine-readable artifact to `.ui/gate/last.json`, and exits non-zero when the
 * project is not actually better than before.
 */

import path from "node:path";
import { uiPaths } from "../paths.mjs";
import {
  appendLog,
  ensureProject,
  mergeGate,
  readProject,
  readTokens,
} from "../protocol.mjs";
import { readJson, writeJson, humanMs, dim, green, red, yellow, cyan, bold } from "../util.mjs";
import { browserSkipChecks, mapBrowserChecks, runBrowserAudit } from "./browser.mjs";
import { checkLighthouse } from "./lighthouse.mjs";
import { checkScript } from "./scripts.mjs";
import { checkMotion } from "./motion.mjs";
import { checkTokens } from "./tokens.mjs";
import { withServer } from "./serve.mjs";

/** Canonical order. Output is stable so diffs of gate logs are readable. */
export const CHECK_IDS = [
  "typecheck",
  "lint",
  "build",
  "tokens",
  "motion",
  "dom",
  "a11y",
  "console",
  "fps",
  "lighthouse",
];

const WEIGHTS = {
  typecheck: 15,
  build: 12,
  lint: 6,
  tokens: 15,
  motion: 10,
  dom: 10,
  a11y: 20,
  console: 6,
  fps: 8,
  lighthouse: 10,
};

/** Check ids that need a browser session. */
const BROWSER_CHECKS = new Set(["dom", "a11y", "console", "fps"]);

/**
 * @typedef {Object} GateCheck
 * @property {string} id
 * @property {string} label
 * @property {"pass" | "fail" | "warn" | "skip"} status
 * @property {number} durationMs
 * @property {string} summary
 * @property {Array<any>} findings
 * @property {any} [details]
 */

/**
 * @typedef {Object} GateResult
 * @property {string} version
 * @property {string} generatedAt
 * @property {number} durationMs
 * @property {boolean} passed
 * @property {number} score
 * @property {GateCheck[]} checks
 * @property {string[]} failed
 * @property {string[]} skipped
 * @property {string[]} warned
 * @property {string[]} ran
 * @property {any} meta
 */

/**
 * @param {{
 *   cwd?: string,
 *   checks?: string[],
 *   project?: any,
 *   url?: string | null,
 *   serve?: string | null,
 *   requireAll?: boolean,
 *   lighthouse?: boolean,
 *   stream?: boolean,
 *   log?: (line: string) => void,
 *   persist?: boolean,
 * }} [options]
 * @returns {Promise<GateResult>}
 */
export async function runGate(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const started = Date.now();
  const log = options.log ?? (() => {});

  const project = options.project ?? readProject(cwd) ?? ensureProject({ cwd });
  /** @type {any} */
  const patch = {};
  if (options.url !== undefined) patch.url = options.url;
  if (options.serve !== undefined) patch.serve = options.serve;
  const gate = mergeGate(project.gate, patch);
  if (options.lighthouse) gate.lighthouse = { ...gate.lighthouse, enabled: true };

  const requested = normalizeChecks(options.checks);
  const enabled = requested.length > 0 ? requested : normalizeChecks(gate.checks);
  const unknown = enabled.filter((id) => !CHECK_IDS.includes(id));
  const selected = enabled.filter((id) => CHECK_IDS.includes(id));
  const tokens = readTokens(cwd);

  /** @type {GateCheck[]} */
  const checks = [];

  for (const id of ["typecheck", "lint", "build"]) {
    if (!selected.includes(id)) continue;
    log(`check: ${id}`);
    checks.push(await checkScript(id, { cwd, project, timeoutMs: gate.timeoutMs, stream: options.stream }));
  }

  if (selected.includes("tokens")) {
    log("check: tokens");
    checks.push(checkTokens({ cwd, gate, tokens }));
  }

  if (selected.includes("motion")) {
    log("check: motion");
    checks.push(checkMotion({ cwd, gate, stack: project.stack }));
  }

  const browserIds = selected.filter((id) => BROWSER_CHECKS.has(id));
  if (browserIds.length > 0) {
    log(`check: ${browserIds.join(", ")} (browser)`);
    const session = await withServer({ cwd, gate, project, log }, async (url) => {
      return runBrowserAudit({ cwd, gate, url });
    });

    if (!session.result?.ok) {
      const reason = session.reason ?? session.result?.reason ?? "browser audit unavailable";
      const hint = session.hint ?? session.result?.hint;
      const portNote = session.output ? `\n${session.output}` : "";
      checks.push(...browserSkipChecks(`${reason}${portNote}`, hint).filter((check) => browserIds.includes(check.id)));
    } else {
      const mapped = mapBrowserChecks(session.result.report, gate, session.result.durationMs);
      checks.push(...mapped.filter((check) => browserIds.includes(check.id)));
    }
  }

  if (selected.includes("lighthouse") && gate.lighthouse?.enabled) {
    log("check: lighthouse");
    const session = await withServer({ cwd, gate, project, log }, async (url) =>
      checkLighthouse({ cwd, url, gate, outFile: uiPaths(cwd).gateLighthouse, log }),
    );
    if (session.result) checks.push(session.result);
    else {
      checks.push({
        id: "lighthouse",
        label: "Lighthouse",
        status: "skip",
        durationMs: 0,
        summary: session.reason ?? "lighthouse could not run",
        findings: [],
        details: { reason: session.reason, hint: session.hint },
      });
    }
  }

  const ordered = CHECK_IDS.map((id) => checks.find((check) => check.id === id)).filter(Boolean);
  const failed = ordered.filter((check) => check.status === "fail").map((check) => check.id);
  const skipped = ordered.filter((check) => check.status === "skip").map((check) => check.id);
  const warned = ordered.filter((check) => check.status === "warn").map((check) => check.id);
  const requireAll = options.requireAll ?? gate.requireAll ?? false;
  const passed = failed.length === 0 && (!requireAll || skipped.length === 0);

  /** @type {GateResult} */
  const result = {
    version: "1",
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    passed,
    score: scoreChecks(ordered),
    checks: ordered,
    failed,
    skipped,
    warned,
    ran: ordered.filter((check) => check.status !== "skip").map((check) => check.id),
    meta: {
      url: gate.url,
      serve: gate.serve,
      profile: gate.profile,
      unknownChecks: unknown,
      cwd,
      requireAll: Boolean(requireAll),
      stack: project.stack?.framework?.name ?? null,
    },
  };

  if (options.persist !== false) {
    const paths = uiPaths(cwd);
    writeJson(paths.gateLast, result);
    appendLog(cwd, {
      actor: "gate",
      title: passed ? `gate passed (score ${result.score})` : `gate failed: ${failed.join(", ")}`,
      status: passed ? "ok" : "fail",
      body: ordered
        .filter((check) => check.status !== "pass")
        .map((check) => `- ${check.status.toUpperCase()} ${check.id}: ${check.summary}`)
        .join("\n"),
      meta: {
        score: result.score,
        duration: humanMs(result.durationMs),
        checks: ordered.map((check) => check.id).join(","),
      },
    });
  }

  return result;
}

/**
 * @param {GateCheck[]} checks
 */
export function scoreChecks(checks) {
  let earned = 0;
  let total = 0;
  for (const check of checks) {
    if (check.status === "skip") continue;
    const weight = WEIGHTS[check.id] ?? 5;
    total += weight;
    earned += weight * (check.status === "pass" ? 1 : check.status === "warn" ? 0.6 : 0);
  }
  if (total === 0) return 0;
  return Math.round((earned / total) * 100);
}

/**
 * @param {string[] | string | undefined} checks
 */
function normalizeChecks(checks) {
  if (checks == null) return [];
  const list = Array.isArray(checks) ? checks : String(checks).split(/[,\s]+/);
  return list.map((check) => check.trim().toLowerCase()).filter(Boolean);
}

/**
 * Human-readable, agent-readable rendering. Deterministic ordering, explicit
 * status words, absolute paths relative to the project.
 * @param {GateResult} result
 * @param {{ maxFindings?: number, verbose?: boolean }} [options]
 */
export function formatGate(result, options = {}) {
  const maxFindings = options.maxFindings ?? 10;
  const lines = [];
  const statusColor = { pass: green, fail: red, warn: yellow, skip: cyan };
  const statusLabel = { pass: "PASS", fail: "FAIL", warn: "WARN", skip: "SKIP" };

  lines.push(
    `${bold("gate")} ${dim("·")} ${result.checks.length} checks ${dim("·")} ${humanMs(result.durationMs)} ${dim("·")} profile ${result.meta?.profile ?? "standard"}`,
  );

  for (const check of result.checks) {
    const label = statusLabel[check.status].padEnd(4);
    const name = check.id.padEnd(10);
    lines.push(
      `${statusColor[check.status](label)} ${name} ${dim(humanMs(check.durationMs).padStart(7))}  ${check.summary}`,
    );
    const findings = check.findings ?? [];
    if (findings.length > 0) {
      const shown = options.verbose ? findings : findings.slice(0, maxFindings);
      for (const finding of shown) {
        const where = finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""}` : "";
        const sev = finding.severity === "error" ? red("✗") : finding.severity === "warning" ? yellow("!") : dim("·");
        lines.push(`     ${sev} ${where ? `${dim(where)} ` : ""}${finding.message}`);
        if (finding.snippet && options.verbose) lines.push(`       ${dim(finding.snippet)}`);
        if (finding.help && options.verbose) lines.push(`       ${dim(`→ ${finding.help}`)}`);
      }
      if (!options.verbose && findings.length > maxFindings) {
        lines.push(`     ${dim(`… ${findings.length - maxFindings} more`)}`);
      }
    }
    if (check.status === "skip" && check.details?.hint) {
      lines.push(`     ${dim(`→ ${check.details.hint}`)}`);
    }
    if (check.status === "fail" && check.details?.errorLines?.length) {
      for (const error of check.details.errorLines.slice(0, 8)) {
        lines.push(`     ${dim(`  ${error.text.slice(0, 180)}`)}`);
      }
    }
  }

  const summary = result.passed
    ? green(`RESULT PASS · score ${result.score}/100`)
    : red(`RESULT FAIL · score ${result.score}/100`);
  const parts = [
    `${result.ran.length} ran`,
    ...(result.failed.length ? [red(`${result.failed.length} failed: ${result.failed.join(", ")}`)] : []),
    ...(result.warned.length ? [yellow(`${result.warned.length} warned: ${result.warned.join(", ")}`)] : []),
    ...(result.skipped.length ? [cyan(`${result.skipped.length} skipped: ${result.skipped.join(", ")}`)] : []),
  ];
  lines.push("");
  lines.push(`${summary} ${dim("·")} ${parts.join(` ${dim("·")} `)}`);
  return lines.join("\n");
}

/**
 * The exact text handed back to an implementer when a task fails. No prose, no
 * summaries of summaries: check id, summary, findings with file:line, and the
 * raw error lines for compiler/linter failures.
 * @param {GateResult} result
 * @param {number} [maxFindings]
 */
export function formatGateFeedback(result, maxFindings = 12) {
  const failed = result.checks.filter((check) => check.status === "fail" || check.status === "warn");
  if (failed.length === 0) return "Gate passed on every check.";
  const out = [];
  out.push(`Gate result: FAIL (score ${result.score}/100).`);
  out.push(`Failed checks: ${result.failed.join(", ") || "none"}.`);
  out.push("");
  for (const check of failed) {
    out.push(`## ${check.status.toUpperCase()} ${check.id} — ${check.summary}`);
    for (const finding of (check.findings ?? []).slice(0, maxFindings)) {
      const where = finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""} ` : "";
      out.push(`- [${finding.rule}] ${where}${finding.message}`);
      if (finding.help) out.push(`  fix: ${finding.help}`);
    }
    if (check.details?.errorLines?.length) {
      out.push("Error lines:");
      for (const error of check.details.errorLines.slice(0, 20)) out.push(`  ${error.text}`);
    } else if (check.details?.output) {
      const tail = String(check.details.output).split("\n").slice(-25).join("\n");
      out.push("Output tail:");
      out.push(tail);
    }
    out.push("");
  }
  return out.join("\n");
}

/**
 * Load the most recent gate artifact, if any.
 * @param {string} cwd
 */
export function readLastGate(cwd = process.cwd()) {
  return readJson(uiPaths(cwd).gateLast, null);
}

export { WEIGHTS };
