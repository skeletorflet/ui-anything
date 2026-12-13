/**
 * The `.ui/` protocol: shared files instead of chat.
 *
 * Every agent writes to the same handful of files with the same shapes. A run
 * can be interrupted, inspected, resumed, or replayed by a different harness
 * without losing a single decision — because the decisions live on disk, not in
 * a conversation that ends when the context window does.
 */

import path from "node:path";
import process from "node:process";
import { ASSETS, uiPaths } from "./paths.mjs";
import { appendTaskNote, formatPlan, parsePlan, setTaskStatus, summarizePlan } from "./plan.mjs";
import { detectStack } from "./detect.mjs";
import { ensureDir, exists, readJson, readText, writeJson, writeText } from "./util.mjs";

export const PROTOCOL_VERSION = 1;

/** Default gate configuration. Everything measurable, nothing subjective. */
export const DEFAULT_GATE = {
  profile: "standard",
  checks: [
    "typecheck",
    "lint",
    "build",
    "tokens",
    "motion",
    "dom",
    "a11y",
    "console",
    "fps",
  ],
  /**
   * URL the browser checks hit. `null` means "start the app with `serve`".
   * @type {string | null}
   */
  url: null,
  /**
   * Command that starts the app (e.g. `npm run dev`). Empty means the gate
   * expects an already-running server at `url`.
   * @type {string | null}
   */
  serve: null,
  serveTimeoutMs: 120_000,
  /** Treat skipped checks as failures (recommended in CI). */
  requireAll: false,
  browser: {
    engine: "chromium",
    viewport: { width: 1440, height: 900 },
    routes: ["/"],
    mobile: false,
    screenshots: false,
    waitMs: 700,
  },
  axe: {
    impacts: ["critical", "serious"],
    maxViolations: 0,
    tags: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
  },
  console: { maxErrors: 0 },
  dom: {
    maxImagesWithoutAlt: 0,
    maxUnlabeledControls: 0,
    maxDuplicateIds: 0,
    maxH1: 1,
    requireMain: false,
    requireLang: false,
  },
  fps: {
    scrollSteps: 14,
    maxLongTasks: 2,
    maxLongTaskMs: 120,
    p95FrameMs: 26,
  },
  tokens: {
    strict: true,
    maxHardcodedColors: 0,
    ignore: [],
  },
  motion: {
    maxFindings: 0,
    requireReducedMotion: true,
    forbidLayoutAnimations: true,
  },
  lighthouse: {
    enabled: false,
    minPerformance: 0.85,
    minAccessibility: 0.95,
    minBestPractices: 0.9,
    minSeo: 0.9,
  },
  timeoutMs: 15 * 60_000,
};

/** @typedef {typeof DEFAULT_GATE} GateConfig */

/**
 * @typedef {Object} Project
 * @property {number} version
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string} request
 * @property {string} harness
 * @property {string} [model]
 * @property {any} stack
 * @property {GateConfig} gate
 * @property {{ allowNetwork: boolean, commitPerTask: boolean, branch: string | null }} loop
 */

/**
 * Create `.ui/` if needed and keep existing state (idempotent).
 * @param {{ cwd?: string, request?: string, harness?: string, force?: boolean, gatePatch?: Partial<GateConfig> }} [options]
 * @returns {Project}
 */
export function ensureProject(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const paths = uiPaths(cwd);
  ensureDir(paths.dir);
  ensureDir(paths.gateDir);

  const stack = detectStack(cwd);
  const existing = readProject(cwd);
  const now = new Date().toISOString();

  /** @type {Project} */
  const project = {
    version: PROTOCOL_VERSION,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    request: options.request ?? existing?.request ?? "",
    harness: options.harness ?? existing?.harness ?? detectHarness(),
    model: existing?.model,
    stack,
    gate: mergeGate(existing?.gate ?? DEFAULT_GATE, {
      ...(options.gatePatch ?? {}),
      url: existing?.gate?.url ?? options.gatePatch?.url ?? stack.devUrl,
      serve: existing?.gate?.serve ?? options.gatePatch?.serve ?? null,
    }),
    loop: {
      allowNetwork: existing?.loop?.allowNetwork ?? true,
      commitPerTask: existing?.loop?.commitPerTask ?? false,
      branch: existing?.loop?.branch ?? null,
    },
  };

  writeJson(paths.project, project);

  if (!exists(paths.state)) {
    writeJson(paths.state, {
      version: PROTOCOL_VERSION,
      phase: "init",
      request: project.request,
      startedAt: now,
      updatedAt: now,
      currentTask: null,
      attempts: {},
      tasks: {},
      gateFailures: [],
    });
  }

  if (!exists(paths.log)) {
    writeText(paths.log, buildLogHeader(project));
  }
  if (!exists(paths.decisions)) {
    writeText(
      paths.decisions,
      [
        "# Decisions",
        "",
        "Every non-obvious call an agent makes goes here, one bullet per decision,",
        "with the reason. Future agents read this before re-litigating a choice.",
        "",
      ].join("\n"),
    );
  }
  if (!exists(paths.tokens)) writeJson(paths.tokens, defaultTokens(stack));
  if (!exists(paths.plan)) {
    writeText(paths.plan, emptyPlan(project.request));
  }

  return project;
}

/**
 * @param {string} cwd
 * @returns {Project | null}
 */
export function readProject(cwd = process.cwd()) {
  return /** @type {Project | null} */ (readJson(uiPaths(cwd).project, null));
}

/** @param {Partial<GateConfig>} base @param {Partial<GateConfig>} patch */
export function mergeGate(base, patch) {
  const merged = { ...DEFAULT_GATE, ...base, ...patch };
  for (const key of Object.keys(DEFAULT_GATE)) {
    const value = /** @type {any} */ (patch)[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      merged[key] = { .../** @type {any} */ (DEFAULT_GATE)[key], .../** @type {any} */ (base)?.[key], ...value };
    }
  }
  if (!Array.isArray(merged.checks) || merged.checks.length === 0) merged.checks = [...DEFAULT_GATE.checks];
  return merged;
}

/**
 * Read plan text + parsed plan, creating the file when missing.
 * @param {string} cwd
 */
export function readPlan(cwd = process.cwd()) {
  const paths = uiPaths(cwd);
  const text = readText(paths.plan) ?? emptyPlan(readProject(cwd)?.request ?? "");
  return { text, plan: parsePlan(text), paths };
}

/**
 * @param {string} cwd
 * @param {string} text
 */
export function writePlan(cwd, text) {
  writeText(uiPaths(cwd).plan, text.endsWith("\n") ? text : `${text}\n`);
}

/**
 * @param {string} cwd
 * @param {string} id
 * @param {import("./plan.mjs").TaskStatus} status
 */
export function updateTaskStatus(cwd, id, status) {
  const { text } = readPlan(cwd);
  const next = setTaskStatus(text, id, status);
  if (next.task) writePlan(cwd, next.text);
  return next.task;
}

/**
 * @param {string} cwd
 * @param {string} id
 * @param {string} note
 */
export function noteTask(cwd, id, note) {
  const { text } = readPlan(cwd);
  writePlan(cwd, appendTaskNote(text, id, note));
}

/**
 * @param {string} cwd
 * @param {{ phase?: string, currentTask?: string | null, attempts?: Record<string, number>, tasks?: Record<string, string>, note?: string, request?: string }} patch
 */
export function updateState(cwd, patch) {
  const paths = uiPaths(cwd);
  const current = readJson(paths.state, {}) ?? {};
  const next = {
    version: PROTOCOL_VERSION,
    phase: "idle",
    attempts: {},
    tasks: {},
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  writeJson(paths.state, next);
  return next;
}

/** @param {string} cwd */
export function readState(cwd = process.cwd()) {
  return readJson(uiPaths(cwd).state, { phase: "idle", attempts: {}, tasks: {} });
}

/**
 * Append one structured entry to `.ui/log.md`.
 * @param {string} cwd
 * @param {{ actor: string, title: string, body?: string, status?: "ok" | "fail" | "info", meta?: Record<string, unknown> }} entry
 */
export function appendLog(cwd, entry) {
  const paths = uiPaths(cwd);
  const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  const icon = entry.status === "fail" ? "✗" : entry.status === "ok" ? "✓" : "·";
  const lines = [`## ${stamp} ${icon} ${entry.actor} — ${entry.title}`];
  if (entry.meta) {
    const pairs = Object.entries(entry.meta)
      .filter(([, value]) => value != null && value !== "")
      .map(([key, value]) => `${key}=\`${String(value).replace(/`/g, "'")}\``);
    if (pairs.length) lines.push("", pairs.join(" · "));
  }
  if (entry.body && entry.body.trim()) lines.push("", entry.body.trim());
  lines.push("");
  const existing = readText(paths.log) ?? buildLogHeader(readProject(cwd));
  writeText(paths.log, `${existing.trimEnd()}\n\n${lines.join("\n")}`);
}

/**
 * @param {string} cwd
 * @param {string} decision
 */
export function appendDecision(cwd, decision) {
  const paths = uiPaths(cwd);
  const existing = readText(paths.decisions) ?? "# Decisions\n";
  writeText(paths.decisions, `${existing.trimEnd()}\n\n- ${decision.trim()}\n`);
}

/** @param {string} cwd */
export function readAudit(cwd = process.cwd()) {
  return readJson(uiPaths(cwd).audit, null);
}

/** @param {string} cwd */
export function readBaseline(cwd = process.cwd()) {
  return readJson(uiPaths(cwd).baseline, null);
}

/**
 * @param {string} cwd
 * @param {any} audit
 */
export function writeAudit(cwd, audit) {
  writeJson(uiPaths(cwd).audit, audit);
}

/**
 * @param {string} cwd
 * @param {any} audit
 */
export function writeBaseline(cwd, audit) {
  writeJson(uiPaths(cwd).baseline, audit);
}

/**
 * @param {string} cwd
 */
export function readTokens(cwd = process.cwd()) {
  return readJson(uiPaths(cwd).tokens, defaultTokens(detectStack(cwd)));
}

/**
 * Status payload shared by `ui-anything status` and the pi extension.
 * @param {string} cwd
 */
export function readStatus(cwd = process.cwd()) {
  const paths = uiPaths(cwd);
  const project = readProject(cwd);
  const state = readState(cwd);
  const { plan } = readPlan(cwd);
  const audit = readAudit(cwd);
  const baseline = readBaseline(cwd);
  const gate = readJson(paths.gateLast, null);
  return {
    initialized: Boolean(project),
    request: project?.request ?? "",
    harness: project?.harness ?? null,
    phase: state.phase ?? "idle",
    currentTask: state.currentTask ?? null,
    attempts: state.attempts ?? {},
    plan: summarizePlan(plan),
    tasks: plan.tasks.map((task) => ({ id: task.id, title: task.title, status: task.status, owner: task.owner })),
    gate: gate ? { passed: gate.passed, failed: gate.failed, score: gate.score } : null,
    audit: audit ? { generatedAt: audit.generatedAt, score: audit.score } : null,
    improved: audit && baseline ? { score: baseline.score, delta: (audit.score ?? 0) - (baseline.score ?? 0) } : null,
    files: paths,
  };
}

/**
 * Template reading with a hard failure instead of a silent empty string: a
 * missing template is a packaging bug, not a user error.
 * @param {string} name
 */
export function template(name) {
  const file = path.join(ASSETS.templates, name);
  const text = readText(file);
  if (text == null) throw new Error(`Missing template: ${file}`);
  return text;
}

/**
 * @param {string | undefined} request
 */
export function emptyPlan(request) {
  return template("plan.md")
    .replaceAll("{{REQUEST}}", (request ?? "").trim() || "(no request yet)")
    .replaceAll("{{DATE}}", new Date().toISOString().slice(0, 19).replace("T", " "));
}

/**
 * @param {any} stack
 */
export function defaultTokens(stack) {
  /** @type {Record<string, string>} */
  const colors = {};
  /** @type {Record<string, string>} */
  const others = {};
  for (const [name, value] of Object.entries(stack?.tokens?.rootVariables ?? {})) {
    if (/color|bg|background|surface|text|border|accent|brand|fg|muted|fg-|primary|secondary/i.test(name)) {
      colors[name] = /** @type {string} */ (value);
    } else {
      others[name] = /** @type {string} */ (value);
    }
  }
  return {
    version: PROTOCOL_VERSION,
    generatedAt: new Date().toISOString(),
    source: stack?.tokens?.files ?? [],
    strategy: stack?.styling?.tailwind ? "tailwind-theme" : "css-variables",
    color: colors,
    space: {},
    radius: {},
    shadow: {},
    typography: { fontFamily: {}, fontSize: {}, lineHeight: {}, letterSpacing: {}, fontWeight: {} },
    breakpoints: {},
    motion: { duration: {}, easing: {} },
    other: others,
    notes: [
      "Fill this in before any visual task. Every later task must reference these names.",
      "The gate's token check reports hardcoded colors that bypass this file.",
    ],
  };
}

/** @param {any} project */
function buildLogHeader(project) {
  return [
    "# UI Log",
    "",
    `Request: ${project?.request || "(none)"}`,
    "Append-only. Newest entries at the bottom. Written by every agent and by the gate.",
    "",
  ].join("\n");
}

/**
 * Which agent harness is running the CLI, from environment hints.
 * @returns {"pi" | "claude" | "codex" | "opencode" | "unknown"}
 */
export function detectHarness() {
  const env = process.env;
  if (env.PI_SESSION_ID || env.PI_AGENT_DIR || /[\\/]\.pi[\\/]/.test(env.npm_config_prefix ?? "")) return "pi";
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "claude";
  if (env.CODEX_HOME || env.CODEX_SANDBOX) return "codex";
  if (env.OPENCODE || env.OPENCODE_CONFIG) return "opencode";
  return "unknown";
}

/**
 * Small file-backed memo used by `run` to resume a task after an interruption.
 * @param {string} cwd
 * @param {string} id
 * @param {string} fingerprint
 */
export function taskFingerprint(cwd, id, fingerprint) {
  const state = readState(cwd);
  const tasks = { ...(state.tasks ?? {}) };
  tasks[id] = fingerprint;
  updateState(cwd, { tasks });
}

export { uiPaths, formatPlan, parsePlan };
