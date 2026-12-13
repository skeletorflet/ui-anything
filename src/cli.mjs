#!/usr/bin/env node
/**
 * ui-anything CLI.
 *
 * Commands stay thin: they parse flags, call one module, print text. All the
 * judgement lives in modules that are unit-tested (`plan`, `gate/*`, `audit`).
 */

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { PACKAGE_ROOT } from "./paths.mjs";
import {
  appendDecision,
  appendLog,
  ensureProject,
  readAudit,
  readBaseline,
  readPlan,
  readProject,
  readState,
  readTokens,
  readStatus,
  writeAudit,
  writeBaseline,
} from "./protocol.mjs";
import { readyTasks, summarizePlan, taskBlock } from "./plan.mjs";
import { buildAudit, validateAudit } from "./audit.mjs";
import { describeStack } from "./detect.mjs";
import { formatGate, formatGateFeedback, readLastGate, runGate } from "./gate/index.mjs";
import { resolveModule } from "./gate/browser.mjs";
import { runLoop } from "./loop.mjs";
import { runAgent, resolveCli, defaultRunner, RUNNERS } from "./agents/run.mjs";
import { getAgent, listAgents } from "./agents/registry.mjs";
import { applySetup, harnessInstalled, planSetup, uninstallSetup } from "./setup.mjs";
import {
  boolFlag,
  bullets,
  confirm,
  cyan,
  dim,
  fail,
  green,
  heading,
  info,
  listFlag,
  localBin,
  ok,
  paint,
  parseArgs,
  readJson,
  readText,
  say,
  section,
  stringFlag,
  warn,
  which,
} from "./util.mjs";

const pkg = JSON.parse(readText(path.join(PACKAGE_ROOT, "package.json")) ?? "{}");

const FLAG_SPEC = {
  aliases: {
    r: "agent-runner",
    y: "yes",
    h: "help",
    v: "version",
    u: "url",
    c: "checks",
    m: "max-tasks",
    f: "force",
  },
  lists: ["checks", "harness"],
  booleans: [
    "help",
    "version",
    "yes",
    "json",
    "verbose",
    "require-all",
    "lighthouse",
    "dry-run",
    "commit",
    "fast",
    "keep-going",
    "stream",
    "unsafe",
    "resume",
    "uninstall",
    "no-agent",
    "update-baseline",
    "ci",
  ],
};

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2)) {
  const { _, flags } = parseArgs(argv, FLAG_SPEC);
  const command = _[0] ?? (boolFlag(flags, "version") ? "version" : boolFlag(flags, "help") ? "help" : "help");
  const rest = _.slice(1);

  try {
    switch (command) {
      case "help":
      case "--help":
        say(helpText());
        return 0;
      case "version":
        say(`ui-anything ${pkg.version}`);
        return 0;
      case "init":
        return commandInit(flags);
      case "setup":
        return await commandSetup(flags);
      case "doctor":
        return await commandDoctor(flags);
      case "gate":
        return await commandGate(flags);
      case "audit":
        return await commandAudit(flags);
      case "run":
        return await commandRun(flags, rest);
      case "task":
        return await commandTask(flags, rest);
      case "explain":
        return await commandExplain(flags);
      case "status":
        return commandStatus(flags);
      case "agents":
        return commandAgents(rest, flags);
      case "log":
        return commandLog(rest);
      case "plan":
        return commandPlan(flags);
      default:
        fail(`unknown command: ${command}`);
        say(helpText());
        return 2;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(message);
    if (process.env.UI_ANYTHING_DEBUG && error instanceof Error && error.stack) {
      say(dim(error.stack));
    }
    return 1;
  }
}

/* -------------------------------------------------------------------------- */
/* Commands                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * @param {Record<string, any>} flags
 */
function commandInit(flags) {
  const cwd = process.cwd();
  const request = stringFlag(flags, "request") ?? process.env.UI_ANYTHING_REQUEST ?? "";
  const url = stringFlag(flags, "url") ?? null;
  const serve = stringFlag(flags, "serve") ?? null;
  const project = ensureProject({
    cwd,
    request,
    gatePatch: { ...(url ? { url } : {}), ...(serve ? { serve } : {}) },
  });

  heading("ui-anything init");
  ok(`project detected: ${project.stack.framework.name} · ${project.stack.packageManager}`);
  info(`tokens: ${project.stack.tokens.files.length ? project.stack.tokens.files.join(", ") : "none detected"}`);
  info(`motion: ${project.stack.motion.framerMotion ? "framer-motion" : project.stack.motion.gsap ? "gsap" : "CSS"} · reduced-motion ${project.stack.motion.respectsReducedMotion ? "handled" : "MISSING"}`);
  info(`dev: ${project.stack.commands.dev ?? "—"} · url: ${project.gate.url ?? "—"}`);
  say("");
  say(bullets([
    "`.ui/project.json` — stack + gate config",
    "`.ui/tokens.json` — token skeleton to fill",
    "`.ui/plan.md` — empty queue",
    "`.ui/log.md` · `.ui/decisions.md`",
  ]));
  say("");
  say(`next: ${cyan('ui-anything gate')} ${dim("# measure")} · ${cyan('ui-anything run "<request>" --yes')}`);
  return 0;
}

/**
 * @param {Record<string, any>} flags
 */
async function commandSetup(flags) {
  const scope = stringFlag(flags, "scope") === "project" ? "project" : "user";
  const dryRun = boolFlag(flags, "dry-run");
  let harnesses = listFlag(flags, "harness");

  if (harnesses.length === 0) {
    for (const candidate of ["pi", "claude", "opencode", "codex"]) {
      if (await harnessInstalled(candidate)) harnesses.push(candidate);
    }
  }

  if (harnesses.length === 0) {
    warn("no supported harness detected — pass --harness pi|claude|opencode|codex");
    return 2;
  }

  heading(`ui-anything setup ${dim(`(${scope} scope)`)}`);

  if (boolFlag(flags, "uninstall")) {
    const results = await uninstallSetup({ harnesses, scope });
    for (const result of results) {
      ok(`${result.harness}: removed ${result.removed.length} file(s)`);
    }
    return 0;
  }

  const results = await applySetup({ harnesses, scope, dryRun });
  for (const result of results) {
    const status = result.written === 0 ? dim("unchanged") : green(`${result.written} written`);
    ok(`${result.harness.padEnd(9)} ${status} ${dim(result.base)}`);
    if (boolFlag(flags, "verbose")) {
      for (const file of result.files) say(`  ${dim(path.relative(process.cwd(), file))}`);
    }
  }

  say("");
  say(bullets([
    "every installed file is recorded in the harness manifest (`.ui-anything.json`)",
    "slash commands: `/ui`, `/ui-audit`, `/ui-fix`, `/ui-status`",
    "agents: 8 roles installed as subagents where the harness supports them",
    `uninstall: ${cyan("ui-anything setup --uninstall")}`,
  ]));
  if (dryRun) say(yellowLine("dry run: nothing was written"));
  return 0;
}

/**
 * @param {Record<string, any>} flags
 */
async function commandDoctor(flags) {
  const cwd = process.cwd();
  const project = readProject(cwd);
  const json = boolFlag(flags, "json");
  heading("ui-anything doctor");

  const node = process.versions.node;
  const major = Number(node.split(".")[0]);
  check(major >= 20, `node ${node}`, "Node 20.11+ required");

  const git = await resolveCli("git");
  check(Boolean(git), `git ${git ? "" : "not found"}`, "Recommended: per-task commits and resumable history");

  const harnesses = {};
  for (const runner of ["pi", "claude", "opencode", "codex"]) {
    const resolved = await resolveCli(runner);
    harnesses[runner] = resolved ? resolved.source : null;
    check(Boolean(resolved), `${runner} ${resolved ? `· ${resolved.source}` : "not installed"}`, `Install ${runner} to let the loop drive it`);
  }

  const playwright = resolveModule("playwright", [cwd, PACKAGE_ROOT]) ?? resolveModule("playwright-core", [cwd, PACKAGE_ROOT]);
  check(Boolean(playwright), `playwright ${playwright ? "resolved" : "not installed"}`, "npm i -D playwright && npx playwright install chromium");

  const axe = resolveModule("axe-core", [cwd, PACKAGE_ROOT]);
  check(Boolean(axe), `axe-core ${axe ? "resolved" : "not installed"}`, "npm i -D axe-core");

  const lighthouse = localBin("lighthouse", cwd) ?? (await which("lighthouse"));
  check(Boolean(lighthouse), `lighthouse ${lighthouse ? "found" : "not installed"}`, "Optional: npm i -D lighthouse");

  if (project) {
    say("");
    section("project");
    say(describeStack(project.stack));
    info(`gate url: ${project.gate.url ?? "—"} · serve: ${project.gate.serve ?? "—"}`);
    info(`checks: ${project.gate.checks.join(", ")}`);
    const state = readState(cwd);
    info(`phase: ${state.phase} · current task: ${state.currentTask ?? "—"}`);
  } else {
    say("");
    info("no .ui/ yet — run `ui-anything init`");
  }

  const setupPlan = planSetup({ harnesses: Object.entries(harnesses).filter(([, value]) => value).map(([key]) => key) });
  say("");
  section("harness assets");
  for (const plan of setupPlan) {
    const manifest = readJson(path.join(plan.base, ".ui-anything.json"), null);
    info(`${plan.harness}: ${manifest ? `installed ${manifest.files.length} file(s)` : "not installed"} ${dim(plan.base)}`);
  }

  if (json) {
    say(JSON.stringify({ node, git: Boolean(git), harnesses, playwright: Boolean(playwright), axe: Boolean(axe), lighthouse: Boolean(lighthouse), project: Boolean(project) }, null, 2));
  }

  say("");
  const ready = Boolean(harnesses[defaultRunner(cwd) === "auto" ? "pi" : defaultRunner(cwd)]);
  if (ready) ok("ready to run the loop");
  else warn("no agent runner available — the gate still works, `run` will use `print`");
  return 0;
}

/**
 * @param {Record<string, any>} flags
 */
async function commandGate(flags) {
  const cwd = process.cwd();
  const project = ensureProject({ cwd, request: process.env.UI_ANYTHING_REQUEST });
  const checks = listFlag(flags, "checks");
  const url = stringFlag(flags, "url");
  const serve = stringFlag(flags, "serve");

  const result = await runGate({
    cwd,
    project,
    checks: checks.length > 0 ? checks : undefined,
    url: url ?? undefined,
    serve: serve ?? undefined,
    requireAll: boolFlag(flags, "require-all"),
    lighthouse: boolFlag(flags, "lighthouse"),
    stream: boolFlag(flags, "stream"),
    persist: !boolFlag(flags, "no-persist"),
  });

  if (boolFlag(flags, "json")) {
    say(JSON.stringify(result, null, 2));
  } else {
    say("");
    say(formatGate(result, { verbose: boolFlag(flags, "verbose"), maxFindings: Number(stringFlag(flags, "max-findings") ?? 10) }));
  }

  if (boolFlag(flags, "update-baseline")) {
    const audit = buildAudit({ gate: result, tokens: readTokens(cwd), stack: project.stack });
    writeBaseline(cwd, audit);
    writeAudit(cwd, audit);
    appendLog(cwd, { actor: "cli", title: "baseline updated", status: "ok", meta: { score: audit.score } });
    info("baseline replaced with current measurements");
  }

  return result.passed ? 0 : 1;
}

/**
 * @param {Record<string, any>} flags
 */
async function commandAudit(flags) {
  const cwd = process.cwd();
  const project = ensureProject({ cwd, request: process.env.UI_ANYTHING_REQUEST });
  const result = await runGate({
    cwd,
    project,
    requireAll: boolFlag(flags, "require-all"),
    lighthouse: boolFlag(flags, "lighthouse"),
    log: (line) => info(line),
  });
  const audit = buildAudit({ gate: result, tokens: readTokens(cwd), stack: project.stack });
  writeAudit(cwd, audit);
  if (!readBaseline(cwd)) writeBaseline(cwd, audit);

  say("");
  say(formatGate(result, { maxFindings: 8 }));

  heading(`audit ${dim(`· ${audit.issues.length} issue(s) · score ${audit.score}/100`)}`);
  for (const issue of audit.issues.slice(0, 15)) {
    const color = issue.severity === "critical" ? paint("red", issue.severity) : issue.severity === "high" ? paint("yellow", issue.severity) : dim(issue.severity);
    say(`  ${color.padEnd(10)} ${issue.title}`);
    if (issue.evidence) say(`  ${" ".repeat(10)} ${dim(issue.evidence)}`);
  }
  if (audit.issues.length > 15) say(dim(`  … ${audit.issues.length - 15} more in .ui/audit.json`));

  // Optional model enrichment, exactly the contract the Auditor role signs.
  if (!boolFlag(flags, "no-agent")) {
    const run = await runAgent({
      cwd,
      role: "auditor",
      runner: stringFlag(flags, "agent-runner"),
      model: stringFlag(flags, "model"),
      task: [
        "The deterministic gate just ran. Measured result:",
        "",
        formatGate(result, { maxFindings: 12 }),
        "",
        "`.ui/audit.json` already contains the measured skeleton. Read `.ui/context.md`,",
        "then replace **only** `issues` (8–20 entries, severity ordered) and `summary`.",
        "Keep every other field byte-identical. Valid JSON only.",
      ].join("\n"),
    });
    if (run.runner !== "print") {
      const enriched = readAudit(cwd);
      const problems = validateAudit(enriched);
      if (problems.length > 0) {
        warn(`auditor output rejected: ${problems.slice(0, 3).join("; ")}`);
        writeAudit(cwd, audit);
      } else {
        ok(`audit enriched · ${enriched.issues.length} issue(s)`);
      }
    }
  }

  appendLog(cwd, { actor: "auditor", title: `audit written (${audit.issues.length} issues)`, status: "ok", meta: { score: audit.score } });
  return result.passed ? 0 : 1;
}

/**
 * @param {Record<string, any>} flags
 * @param {string[]} rest
 */
async function commandRun(flags, rest) {
  const cwd = process.cwd();
  const project = readProject(cwd);
  const request = rest.join(" ").trim() || stringFlag(flags, "request") || process.env.UI_ANYTHING_REQUEST || project?.request || "";
  if (!request) {
    fail('missing request: ui-anything run "make the dashboard feel premium"');
    return 2;
  }

  const runner = resolveRunnerFlag(flags);
  if (!runner) return 2;

  const dryRun = boolFlag(flags, "dry-run");
  const yes = boolFlag(flags, "yes") || process.env.UI_ANYTHING_YES === "1";
  if (!yes && !dryRun) {
    const proceed = await confirm(
      `Run the UI loop with ${paint("bold", runner)} for: "${request}"?\nThis invokes the model one process per role and edits files in ${cwd}.`,
      { defaultYes: false },
    );
    if (!proceed) {
      info("cancelled");
      return 0;
    }
  }

  const budget = stringFlag(flags, "time-budget");
  const result = await runLoop({
    cwd,
    request,
    runner,
    model: stringFlag(flags, "model") ?? null,
    maxTasks: Number(stringFlag(flags, "max-tasks") ?? 0) || 0,
    keepGoing: boolFlag(flags, "keep-going"),
    requireAll: boolFlag(flags, "require-all"),
    fast: boolFlag(flags, "fast"),
    commit: boolFlag(flags, "commit"),
    stream: boolFlag(flags, "stream"),
    unsafe: boolFlag(flags, "unsafe"),
    dryRun,
    resume: boolFlag(flags, "resume"),
    timeBudgetMs: budget ? Number(budget) * 60_000 : undefined,
  });

  if (result.dryRun) return 0;
  return result.ok ? 0 : 1;
}

/**
 * @param {Record<string, any>} flags
 * @param {string[]} rest
 */
async function commandTask(flags, rest) {
  const cwd = process.cwd();
  const project = readProject(cwd);
  if (!project) {
    fail("no .ui/project.json — run `ui-anything init` first");
    return 2;
  }
  const { plan } = readPlan(cwd);
  if (plan.tasks.length === 0) {
    fail("plan is empty — run `ui-anything run \"<request>\" --yes` to plan first");
    return 2;
  }

  const id = stringFlag(flags, "id") ?? rest[0];
  const next = readyTasks(plan)[0];
  const target = id ? plan.tasks.find((task) => task.id === id) : next;
  if (!target) {
    fail(id ? `task ${id} not found` : "no ready task (all done, or blocked by dependencies)");
    return 2;
  }

  say(taskBlock(target));
  say("");

  const result = await runLoop({
    cwd,
    request: project.request,
    runner: resolveRunnerFlag(flags) ?? undefined,
    model: stringFlag(flags, "model") ?? null,
    maxTasks: 1,
    onlyTask: target.id,
    resume: true,
    requireAll: boolFlag(flags, "require-all"),
    fast: boolFlag(flags, "fast"),
    commit: boolFlag(flags, "commit"),
    stream: boolFlag(flags, "stream"),
    unsafe: boolFlag(flags, "unsafe"),
    dryRun: boolFlag(flags, "dry-run"),
  });

  return result.ok ? 0 : 1;
}

/**
 * @param {Record<string, any>} flags
 */
async function commandExplain(flags) {
  const cwd = process.cwd();
  const gate = readLastGate(cwd);
  if (!gate) {
    fail("no gate artifact yet — run `ui-anything gate` first");
    return 2;
  }

  const feedback = formatGateFeedback(gate, 20);
  say("");
  say(formatGate(gate, { verbose: true, maxFindings: 30 }));

  const run = await runAgent({
    cwd,
    role: "gate",
    runner: stringFlag(flags, "agent-runner"),
    model: stringFlag(flags, "model"),
    task: [
      "Triage the last gate run. The artifact is `.ui/gate/last.json`.",
      "",
      feedback,
      "",
      "Follow your report format. Verdict must be retry, escalate or accept-as-known-issue.",
    ].join("\n"),
  });

  if (run.runner === "print" || !run.output.trim()) {
    section("triage (no agent runner available)");
    say(feedback);
  } else {
    section("triage");
    say(run.output);
  }
  return 0;
}

/**
 * @param {Record<string, any>} flags
 */
function commandStatus(flags) {
  const cwd = process.cwd();
  const status = readStatus(cwd);

  if (boolFlag(flags, "json")) {
    say(JSON.stringify(status, null, 2));
    return 0;
  }
  if (!status.initialized) {
    info("no .ui/ yet — run `ui-anything init`");
    return 0;
  }

  heading(`ui-anything status ${dim(`· ${status.phase}`)}`);
  say(`Request: ${status.request || "(none)"}`);
  say(`Queue:   ${status.plan.total} total · ${green(String(status.plan.done))} done · ${status.plan.failed ? paint("red", String(status.plan.failed)) : "0"} failed · ${status.plan.pending} pending`);
  if (status.currentTask) say(`Current: ${status.currentTask} (attempt ${status.attempts?.[status.currentTask] ?? 0})`);
  if (status.gate) {
    const label = status.gate.passed ? green("PASS") : paint("red", "FAIL");
    say(`Gate:    ${label} · score ${status.gate.score}/100${status.gate.failed.length ? ` · failed ${status.gate.failed.join(", ")}` : ""}`);
  }
  if (status.improved) {
    const diff = status.improved.delta;
    say(`Score:   ${status.improved.score} → ${status.audit.score} ${diff >= 0 ? green(`+${diff}`) : paint("red", String(diff))}`);
  }

  if (status.tasks.length) {
    say("");
    for (const task of status.tasks) {
      const icon = { done: green("✓"), failed: paint("red", "✗"), active: paint("yellow", "~"), pending: dim("·") }[task.status] ?? "?";
      say(`  ${icon} ${task.id.padEnd(4)} ${task.title} ${dim(`(${task.owner})`)}`);
    }
  }
  return 0;
}

/**
 * @param {string[]} rest
 * @param {Record<string, any>} flags
 */
function commandAgents(rest, flags) {
  const agents = listAgents();
  const sub = rest[0] ?? "list";

  if (sub === "list") {
    heading(`agents ${dim(`· ${agents.length} roles`)}`);
    for (const agent of agents) {
      say(`  ${cyan(agent.name.padEnd(18))} ${agent.writes ? dim(agent.writes) : ""}`);
      say(`  ${" ".repeat(18)} ${agent.description}`);
    }
    return 0;
  }

  const agent = getAgent(sub);
  if (!agent) {
    fail(`unknown agent: ${sub}`);
    return 2;
  }
  say(agent.body);
  if (boolFlag(flags, "json")) say(JSON.stringify(agent, null, 2));
  return 0;
}

/**
 * @param {string[]} rest
 */
function commandLog(rest) {
  const message = rest.join(" ").trim();
  if (!message) {
    fail('missing message: ui-anything log "decided to use 4px base scale"');
    return 2;
  }
  const cwd = process.cwd();
  if (!readProject(cwd)) {
    fail("no .ui/ — run `ui-anything init`");
    return 2;
  }
  appendDecision(cwd, message);
  appendLog(cwd, { actor: "human", title: "note", body: message });
  ok("recorded in .ui/decisions.md and .ui/log.md");
  return 0;
}

/**
 * @param {Record<string, any>} flags
 */
function commandPlan(flags) {
  const cwd = process.cwd();
  if (!readProject(cwd)) {
    fail("no .ui/ — run `ui-anything init`");
    return 2;
  }
  const { plan } = readPlan(cwd);
  const summary = summarizePlan(plan);
  if (boolFlag(flags, "json")) {
    say(JSON.stringify({ summary, tasks: plan.tasks }, null, 2));
    return 0;
  }
  heading(`plan ${dim(`· ${summary.total} tasks`)}`);
  for (const task of plan.tasks) {
    const icon = { done: green("✓"), failed: paint("red", "✗"), active: paint("yellow", "~"), pending: " " }[task.status];
    say(`  [${icon}] ${task.id} — ${task.title}`);
    say(`       ${dim(`owner ${task.owner} · gate ${task.gate.join(",") || "all"}`)}`);
  }
  return 0;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * @param {Record<string, any>} flags
 */
function resolveRunnerFlag(flags) {
  const requested = stringFlag(flags, "agent-runner") ?? process.env.UI_ANYTHING_AGENT_RUNNER ?? "auto";
  if (!RUNNERS.includes(requested)) {
    fail(`unknown runner \`${requested}\` — use one of: ${RUNNERS.join(", ")}`);
    return null;
  }
  if (requested === "auto") return defaultRunner(process.cwd());
  return requested;
}

/**
 * @param {boolean} condition
 * @param {string} label
 * @param {string} hint
 */
function check(condition, label, hint) {
  if (condition) say(`${green("✓")} ${label}`);
  else say(`${paint("yellow", "!")} ${label} ${dim(`— ${hint}`)}`);
}

/**
 * @param {string} text
 */
function yellowLine(text) {
  return paint("yellow", text);
}

/** @returns {string} */
function helpText() {
  return `
${paint("bold", `ui-anything ${pkg.version}`)} ${dim("— a measurable UI/UX upgrade loop for coding agents")}

${paint("bold", "USAGE")}
  ui-anything <command> [options]

${paint("bold", "GETTING STARTED")}
  setup                     Install the skill, 8 agent roles and slash commands into
                            Pi / Claude Code / OpenCode / Codex (auto-detected)
    --harness <ids>         pi,claude,opencode,codex (default: detected)
    --scope project         install inside this repo instead of the home config
    --uninstall             remove everything the manifest installed
    --dry-run
  init                      Detect the stack and create .ui/ (no model calls)
    --request "<text>"      seed the request
    --url <url>             URL the browser checks should hit
    --serve "<cmd>"         command that boots the app (e.g. "npm run dev")
  doctor                    Environment report: harnesses, playwright, axe, lighthouse

${paint("bold", "MEASURE")}
  gate [--checks a,b]       Run the deterministic gate (typecheck, lint, build, tokens,
                            motion, dom, a11y, console, fps, lighthouse)
    --require-all           Treat SKIP as FAIL
    --lighthouse            Enable the opt-in Lighthouse check
    --verbose               Print every finding, snippets and fixes
    --json                  Machine-readable artifact on stdout
    --update-baseline       Replace .ui/baseline.json with the current measurements
  audit                     Gate + write .ui/audit.json (+ optional agent enrichment)
  status [--json]           Queue, phase, last gate score, baseline delta
  plan                      Print the task queue

${paint("bold", "IMPROVE")}
  run "<request>"           Scout → Audit → Plan → [implement → gate → retry] → Audit
    --agent-runner <id>     pi | claude | codex | opencode | generic | print
    --model <name>          Model hint passed to the harness
    --max-tasks <n>         Stop after n tasks
    --keep-going            Continue past a failed task
    --fast                  Cheap gate subset after each attempt
    --commit                git commit after every passing task
    --resume                Reuse existing context.md / audit.json / plan.md
    --time-budget <min>     Stop when the budget is exhausted
    --stream                Stream the harness output
    --unsafe                Skip harness permission prompts (sandboxes only!)
    --dry-run               Write the prompts, run nothing
    --yes                   Do not ask for confirmation (required in CI)
  task [--id T1]            Implement one task from the queue, then stop
  explain                   Triage the last gate failure (read-only Gate role)

${paint("bold", "TOOLBOX")}
  agents [list|show <id>]   The eight role prompts
  log "<decision>"          Append to .ui/decisions.md and .ui/log.md
  version | help

${paint("bold", "ENVIRONMENT")}
  UI_ANYTHING_AGENT_RUNNER  Default harness (pi|claude|codex|opencode)
  UI_ANYTHING_AGENT_CMD     Command for the generic runner (prompt on stdin)
  UI_ANYTHING_BIN           Explicit path to this CLI (used by extensions)
  UI_ANYTHING_YES=1         Skip the confirmation prompt
  NO_COLOR=1                Plain text output

${dim("Docs: https://github.com/skeletorflet/ui-anything")}
`.trimStart();
}

/* Entry point is `bin/ui-anything.mjs`; this guard keeps `main` importable. */
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const code = await main();
  process.exit(code);
}

export { helpText };
