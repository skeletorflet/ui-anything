/**
 * The loop.
 *
 *   Scout → Audit → Plan → [ implement → gate → retry ]* → final Audit → report
 *
 * The loop ends when the plan is done and the gate passes — not when the agent
 * feels finished. Every transition is persisted to `.ui/state.json` so an
 * interrupted run can be resumed by a different harness with the same prompt.
 */

import path from "node:path";
import process from "node:process";
import { PACKAGE_ROOT, uiPaths } from "./paths.mjs";
import {
  appendDecision,
  emptyPlan,
  appendLog,
  ensureProject,
  readAudit,
  readBaseline,
  readProject,
  readTokens,
  updateState,
  updateTaskStatus,
  writeAudit,
  writeBaseline,
  writePlan,
  noteTask,
  readState,
} from "./protocol.mjs";
import { describeStack } from "./detect.mjs";
import { parsePlan, readyTasks, summarizePlan, taskBlock } from "./plan.mjs";
import { buildAudit, validateAudit } from "./audit.mjs";
import { formatGate, formatGateFeedback, runGate } from "./gate/index.mjs";
import { runAgent } from "./agents/run.mjs";
import { writeReport } from "./report.mjs";
import { humanMs, info, ok, run as runProcess, warn, section, fail, say, readText } from "./util.mjs";

/** Checks that are cheap enough to run after every task attempt. */
const FAST_CHECKS = ["typecheck", "tokens", "motion", "dom", "a11y"];

/**
 * @typedef {Object} LoopOptions
 * @property {string} [cwd]
 * @property {string} request
 * @property {string} [runner]
 * @property {string | null} [model]
 * @property {number} [maxTasks]
 * @property {boolean} [keepGoing]
 * @property {boolean} [requireAll]
 * @property {boolean} [fast]
 * @property {boolean} [commit]
 * @property {boolean} [stream]
 * @property {boolean} [unsafe]
 * @property {boolean} [dryRun]
 * @property {boolean} [resume]
 * @property {number} [timeBudgetMs]
 * @property {string} [onlyTask]
 * @property {boolean} [skipFinalAuditor]
 * @property {(line: string) => void} [log]
 */

/**
 * @param {LoopOptions} options
 */
export async function runLoop(options) {
  const cwd = options.cwd ?? process.cwd();
  const startedAt = Date.now();
  const deadline = options.timeBudgetMs ? startedAt + options.timeBudgetMs : null;
  const project = ensureProject({ cwd, request: options.request, harness: options.runner });
  const paths = uiPaths(cwd);
  /** @type {Array<any>} */
  const runs = [];

  const agentOptions = {
    cwd,
    runner: options.runner,
    model: options.model ?? null,
    stream: Boolean(options.stream),
    unsafe: Boolean(options.unsafe),
    dryRun: Boolean(options.dryRun),
  };

  if (!project.request) {
    throw new Error("No request. Run: ui-anything run \"<what to improve>\"");
  }

  // A plan that already exists and has unfinished work is a resumable queue.
  const canResume =
    options.resume &&
    readText(paths.context) != null &&
    readText(paths.audit) != null &&
    parsePlan(readText(paths.plan) ?? "").tasks.length > 0;

  if (canResume) {
    info("resuming from existing .ui/context.md, audit.json and plan.md");
  }

  /* ---------------------------------------------------------------- scout -- */
  if (!canResume) {
    section("1/5 Scout");
    updateState(cwd, { phase: "scout" });
    const scoutTask = [
      "Map this frontend project for a UI/UX upgrade.",
      "",
      "Request from the human:",
      `> ${project.request}`,
      "",
      "Machine-detected stack — verify it, correct anything wrong, and add what it missed:",
      describeStack(project.stack),
      "",
      "Write `.ui/context.md` exactly as your role specifies. Every claim needs a path.",
    ].join("\n");

    const run = await runAgent({ ...agentOptions, role: "scout", task: scoutTask });
    runs.push(run);
    if (run.runner !== "print" && !run.output) warn(`scout produced no output (exit ${run.code})`);
    if (!options.dryRun) {
      const context = readText(paths.context);
      if (context == null || context.trim().length < 80) {
        throw new Error("Scout did not write .ui/context.md — aborting before wasting further model calls.");
      }
      ok(`context.md (${context.split("\n").length} lines)`);
      appendLog(cwd, { actor: "scout", title: "mapped the project", status: "ok", meta: { file: ".ui/context.md" } });
    }
  }

  /* ---------------------------------------------------------------- audit -- */
  let gate = await runGate({ cwd, project, requireAll: options.requireAll, log: (line) => info(line) });
  let audit = buildAudit({ gate, tokens: readTokens(cwd), stack: project.stack });
  writeAudit(cwd, audit);
  if (!readBaseline(cwd)) {
    writeBaseline(cwd, audit);
    info("baseline captured");
  }

  if (!canResume) {
    section("2/5 Auditor");
    updateState(cwd, { phase: "audit" });
    const auditTask = [
      "The deterministic gate just ran. Measured result:",
      "",
      formatGate(gate, { maxFindings: 12 }),
      "",
      `Request from the human: ${project.request}`,
      "",
      "`.ui/audit.json` already contains the measured skeleton. Now read `.ui/context.md`, then",
      "replace **only** the `issues` array (8–20 entries, ordered by severity) plus `summary`.",
      "Keep every other field byte-identical. Reply with the counts your role asks for.",
    ].join("\n");

    const run = await runAgent({ ...agentOptions, role: "auditor", task: auditTask });
    runs.push(run);

    const enriched = readAudit(cwd);
    const problems = validateAudit(enriched);
    if (problems.length > 0) {
      warn(`auditor output rejected (${problems.slice(0, 3).join("; ")}) — keeping measured audit`);
      writeAudit(cwd, audit);
      appendLog(cwd, {
        actor: "auditor",
        title: "enrichment rejected",
        status: "fail",
        body: problems.join("\n"),
      });
    } else {
      audit = enriched;
      ok(`audit.json enriched · ${audit.issues.length} issue(s) · score ${audit.score}`);
      appendLog(cwd, { actor: "auditor", title: `enriched audit with ${audit.issues.length} issue(s)`, status: "ok" });
    }
  } else {
    audit = readAudit(cwd) ?? audit;
  }

  ok(`gate score ${gate.score}/100 · ${gate.failed.length} failed · ${gate.skipped.length} skipped`);

  /* ----------------------------------------------------------------- plan -- */
  if (!canResume) {
    section("3/5 Planner");
    updateState(cwd, { phase: "plan" });
    const current = parsePlan(readText(paths.plan) ?? "");
    if (current.tasks.length === 0) writePlanText(cwd, project.request);
    const planTask = [
      "Turn the request and the measured audit into the task queue.",
      "",
      `Request from the human: ${project.request}`,
      `Audit score: ${audit.score}/100 · ${audit.issues.length} issues.`,
      `Top issues: ${audit.issues
        .slice(0, 8)
        .map((issue) => `${issue.severity}: ${issue.title}`)
        .join(" | ")}`,
      "",
      "Rewrite `.ui/plan.md` from scratch with 5–15 atomic tasks in dependency order.",
      "The current file is an empty queue (no tasks) — do not reuse any placeholder.",
      "Owners: design-system | ux | motion | implementer.",
      "Every `done:` must be provable by the gate. Every `files:` must list globs.",
      "Start from `.ui/tokens.json` — if the token layer is empty, T1 is building it.",
    ].join("\n");

    const before = readText(paths.plan) ?? "";
    let run = await runAgent({ ...agentOptions, role: "planner", task: planTask });
    runs.push(run);

    let after = readText(paths.plan) ?? "";
    let parsed = parsePlan(after);
    let errors = after === before ? ["planner did not rewrite .ui/plan.md"] : validatePlanText(after, parsed);

    if (errors.length > 0 && run.runner !== "print") {
      warn(`plan invalid (${errors.join("; ")}) — one corrective retry`);
      run = await runAgent({
        ...agentOptions,
        role: "planner",
        task: `${planTask}\n\n## Your previous plan was rejected\n\n${errors.map((error) => `- ${error}`).join("\n")}\n\nRewrite .ui/plan.md so the parser accepts it.`,
      });
      runs.push(run);
      after = readText(paths.plan) ?? "";
      parsed = parsePlan(after);
      errors = after === before ? ["planner did not rewrite .ui/plan.md"] : validatePlanText(after, parsed);
    }

    if (options.dryRun) {
      section("dry run complete");
      say("Prompt files written to .ui/agents/*.prompt.md");
      return { ok: true, dryRun: true, runs, plan: parsed, audit, gate };
    }

    if (errors.length > 0) {
      throw new Error(`Planner did not produce a valid plan: ${errors.join("; ")}`);
    }
    if (parsed.tasks.length < 2) {
      warn(`planner produced only ${parsed.tasks.length} task(s) — the request was probably not decomposed`);
    }
    ok(`plan.md · ${parsed.tasks.length} task(s) · ${summarizePlan(parsed).pending} pending`);
    appendLog(cwd, { actor: "planner", title: `planned ${parsed.tasks.length} tasks`, status: "ok" });
  } else if (options.dryRun) {
    return { ok: true, dryRun: true, runs, plan: parsePlan(readText(paths.plan) ?? ""), audit, gate };
  }

  /* ---------------------------------------------------------------- tasks -- */
  section("4/5 Implementation loop");
  let plan = parsePlan(readText(paths.plan) ?? "");
  const queue = options.onlyTask
    ? readyTasks(plan).filter((candidate) => candidate.id === options.onlyTask)
    : readyTasks(plan);
  if (options.onlyTask && queue.length === 0) {
    throw new Error(`task ${options.onlyTask} is not ready (missing, done, or blocked by dependencies)`);
  }
  const limit = options.maxTasks && options.maxTasks > 0 ? Math.min(options.maxTasks, queue.length) : queue.length;
  info(`${queue.length} ready task(s), running ${limit}`);

  let failedTask = null;
  let executed = 0;

  for (const task of queue.slice(0, limit)) {
    if (failedTask) break;
    if (deadline && Date.now() > deadline) {
      warn("time budget exhausted — stopping before the next task");
      break;
    }

    executed += 1;
    updateState(cwd, { phase: "task", currentTask: task.id });
    updateTaskStatus(cwd, task.id, "active");
    section(`${task.id} — ${task.title}`);
    info(`owner ${task.owner} · gate ${task.gate.length ? task.gate.join(",") : "all"} · max ${task.retries} attempt(s)`);

    let feedback = "";
    let passed = false;
    let attempt = 0;
    let attemptsUsed = 0;

    for (attempt = 1; attempt <= task.retries; attempt += 1) {
      attemptsUsed = attempt;
      const state = readState(cwd);
      updateState(cwd, { attempts: { ...(state.attempts ?? {}), [task.id]: attempt } });

      const taskText = [
        `Execute this single task. Nothing else.`,
        "",
        taskBlock(task),
        "",
        `Attempt ${attempt} of ${task.retries}.`,
      ].join("\n");

      const run = await runAgent({
        ...agentOptions,
        role: task.owner === "implementer" ? "implementer" : mapOwner(task.owner),
        task: taskText,
        extra: feedback,
      });
      runs.push({ ...run, task: task.id });

      if (run.runner === "print") {
        warn("agent runner is `print`: no code was changed, stopping the loop");
        await writeReport({
          cwd,
          project,
          baseline: readBaseline(cwd),
          final: audit,
          gate,
          plan,
          runs,
          startedAt,
        });
        return { ok: false, dryRun: true, runs, plan, audit, gate };
      }

      info(`attempt ${attempt}: ${run.ok ? "agent ok" : `agent failed (${run.error ?? run.code})`} in ${humanMs(run.durationMs)}`);

      gate = await runGate({
        cwd,
        project: readProject(cwd),
        checks: task.gate.length > 0 ? task.gate : options.fast ? FAST_CHECKS : undefined,
        requireAll: options.requireAll,
      });

      if (gate.passed) {
        passed = true;
        break;
      }

      feedback = `\n\n## Previous attempt failed — fix exactly this\n\n${formatGateFeedback(gate, 10)}`;
      noteTask(cwd, task.id, `attempt ${attempt}: ${gate.failed.join(", ") || "gate failed"}`);
      warn(`attempt ${attempt} failed: ${gate.failed.join(", ")}`);
      if (deadline && Date.now() > deadline) break;
    }

    if (passed) {
      updateTaskStatus(cwd, task.id, "done");
      ok(`${task.id} done in ${attempt} attempt(s)`);
      appendLog(cwd, {
        actor: task.owner,
        title: `${task.id} ${task.title}`,
        status: "ok",
        meta: { attempts: attempt, score: gate.score },
      });
      plan = parsePlan(readText(paths.plan) ?? "");
      if (options.commit) {
        const committed = await gitCommit(cwd, `ui(${task.id}): ${task.title}`);
        if (committed) ok(`committed ${task.id}`);
      }
    } else {
      updateTaskStatus(cwd, task.id, "failed");
      failedTask = task;
      fail(`${task.id} failed after ${attemptsUsed} attempt(s)`);
      appendLog(cwd, { actor: task.owner, title: `${task.id} failed`, status: "fail", body: gate.failed.join(", ") });
      if (!options.keepGoing) break;
    }
  }

  /* ------------------------------------------------------------ final audit -- */
  section("5/5 Final audit");
  updateState(cwd, { phase: "final-audit", currentTask: null });
  gate = await runGate({ cwd, project: readProject(cwd), requireAll: options.requireAll, log: (line) => info(line) });
  let finalAudit = buildAudit({ gate, tokens: readTokens(cwd), stack: readProject(cwd)?.stack });
  writeAudit(cwd, finalAudit);
  const baseline = readBaseline(cwd) ?? audit;

  if (!options.skipFinalAuditor && agentOptions.runner !== "print") {
    const run = await runAgent({
      ...agentOptions,
      role: "auditor",
      task: [
        "The run is finished. This is the final gate measurement:",
        "",
        formatGate(gate, { maxFindings: 12 }),
        "",
        "`.ui/audit.json` now holds the final measured skeleton. Replace **only** `issues`",
        "(the defects that remain, severity ordered) and `summary`. Keep the score and every",
        "other field exactly as measured. Valid JSON only.",
      ].join("\n"),
    });
    runs.push(run);
    const enriched = readAudit(cwd);
    if (validateAudit(enriched).length === 0) finalAudit = enriched;
    else writeAudit(cwd, finalAudit);
  }

  plan = parsePlan(readText(paths.plan) ?? "");
  const { file, text } = await writeReport({ cwd, project, baseline, final: finalAudit, gate, plan, runs, startedAt });

  appendLog(cwd, {
    actor: "loop",
    title: gate.passed ? "run complete" : "run complete with failures",
    status: gate.passed ? "ok" : "fail",
    body: `score ${baseline.score} → ${finalAudit.score} · ${executed} task(s) executed · report: ${file}`,
  });

  const summary = summarizePlan(plan);
  const complete = summary.pending === 0 && summary.active === 0 && summary.failed === 0 && gate.passed;
  updateState(cwd, { phase: complete ? "done" : failedTask ? "failed" : "stopped", currentTask: null });

  say("");
  say(text.split("\n").slice(0, 22).join("\n"));
  say("");
  info(`full report: ${path.relative(process.cwd(), paths.report)}`);
  info(`log: ${path.relative(process.cwd(), paths.log)} · decisions: ${path.relative(process.cwd(), paths.decisions)}`);
  if (!complete) {
    const limitedByFlag = summary.pending > 0 && !failedTask && Boolean(options.maxTasks);
    warn(
      limitedByFlag
        ? `stopped after ${executed} task(s) by --max-tasks: ${summary.pending} task(s) still queued — run again to continue`
        : `run incomplete: ${summary.pending} pending, ${summary.failed} failed, gate ${gate.passed ? "pass" : "fail"}`,
    );
    if (failedTask) warn(`first failed task: ${failedTask.id} (${failedTask.title})`);
  }

  return {
    ok: complete,
    runs,
    plan,
    audit: finalAudit,
    baseline,
    gate,
    report: file,
    executed,
    failedTask: failedTask?.id ?? null,
    resumed: canResume,
  };
}

/**
 * Map a plan `owner:` to a role id. Roles named in the plan are the design
 * vocabulary; files are the implementation.
 * @param {string} owner
 */
export function mapOwner(owner) {
  const normalized = owner.trim().toLowerCase();
  if (["design-system", "design system", "tokens", "ds"].includes(normalized)) return "design-system";
  if (["ux", "ux/ui", "states"].includes(normalized)) return "ux";
  if (["motion", "animation", "animations"].includes(normalized)) return "motion";
  return "implementer";
}

/**
 * @param {string} text
 * @param {import("./plan.mjs").Plan} parsed
 */
export function validatePlanText(text, parsed) {
  const errors = [];
  if (text.trim() === "") errors.push("plan.md is empty");
  if (parsed.tasks.length === 0) errors.push("no task lines matched `- [ ] T<n> — title`");
  if (parsed.tasks.length > 40) errors.push(`${parsed.tasks.length} tasks is too many (max 40)`);

  const ids = new Set();
  for (const task of parsed.tasks) {
    if (ids.has(task.id)) errors.push(`duplicate task id ${task.id}`);
    ids.add(task.id);
    if (task.title.trim().length < 4) errors.push(`${task.id}: title too short`);
    if (/^Establish design tokens from the current palette$/i.test(task.title.trim())) {
      errors.push(`${task.id}: still the template placeholder — write real tasks`);
    }
    if (!task.done || task.done.trim().length < 8) errors.push(`${task.id}: missing measurable \`done:\``);
    if (task.owner && !["design-system", "ux", "motion", "implementer"].includes(mapOwner(task.owner))) {
      errors.push(`${task.id}: unknown owner \`${task.owner}\``);
    }
    for (const dependency of task.depends) {
      if (!/^T\d+$/.test(dependency)) errors.push(`${task.id}: bad dependency \`${dependency}\``);
    }
  }

  for (const task of parsed.tasks) {
    for (const dependency of task.depends) {
      const index = parsed.tasks.findIndex((candidate) => candidate.id === dependency);
      if (index === -1) errors.push(`${task.id}: depends on missing ${dependency}`);
    }
  }
  return errors.slice(0, 12);
}

/**
 * Commit everything except gate artifacts. Returns true when a commit was made.
 * @param {string} cwd
 * @param {string} message
 */
export async function gitCommit(cwd, message) {
  const inside = await runProcess("git", ["rev-parse", "--is-inside-work-tree"], { cwd, timeoutMs: 10_000 });
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return false;

  const add = await runProcess("git", ["add", "-A", "--", ".", ":(exclude).ui/gate"], { cwd, timeoutMs: 30_000 });
  if (add.code !== 0) return false;

  const staged = await runProcess("git", ["diff", "--cached", "--name-only"], { cwd, timeoutMs: 15_000 });
  if (staged.stdout.trim() === "") return false;

  const commit = await runProcess("git", ["commit", "-m", message, "--no-verify"], { cwd, timeoutMs: 60_000 });
  return commit.code === 0;
}

/**
 * Write a fresh, empty plan whose header carries the real request.
 * @param {string} cwd
 * @param {string} request
 */
function writePlanText(cwd, request) {
  writePlan(cwd, emptyPlan(request));
}

export { PACKAGE_ROOT, appendDecision };
