/**
 * Harness adapters: run one agent role in one subprocess.
 *
 * The prompt travels on **stdin**, never argv. That single decision removes a
 * class of cross-platform bugs (Windows `.cmd` shims, quote escaping, 32 KB
 * command lines) and works identically for Pi, Claude Code, OpenCode and Codex.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { PACKAGE_ROOT, uiPaths } from "../paths.mjs";
import { getAgent } from "./registry.mjs";
import { ensureDir, run, tail, whichAll, writeText } from "../util.mjs";

export const RUNNERS = ["auto", "pi", "claude", "codex", "opencode", "generic", "print"];

/**
 * Roles that write only their protocol file (never source code). Their prompts
 * say so explicitly, and their harness tool list omits `edit`.
 */
export const NO_SOURCE_EDIT_ROLES = new Set(["scout", "planner", "auditor", "gate"]);

/**
 * Roles the harness itself must sandbox: they only read. `gate` writes nothing,
 * so it is the only role that gets `--permission-mode plan` (Claude) or
 * `--sandbox read-only` (Codex).
 */
export const HARD_READ_ONLY_ROLES = new Set(["gate"]);

/**
 * @typedef {Object} AgentRunResult
 * @property {boolean} ok
 * @property {string} role
 * @property {string} runner
 * @property {string} output
 * @property {number | null} code
 * @property {number} durationMs
 * @property {string} promptFile
 * @property {string} command
 * @property {string} [error]
 */

/**
 * @param {string} cwd
 */
export function defaultRunner(cwd) {
  const env = process.env;
  if (env.UI_ANYTHING_AGENT_RUNNER) return env.UI_ANYTHING_AGENT_RUNNER;
  if (env.PI_SESSION_ID || env.PI_AGENT_DIR) return "pi";
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "claude";
  if (env.CODEX_HOME || env.CODEX_SANDBOX) return "codex";
  if (env.OPENCODE || env.OPENCODE_CONFIG) return "opencode";
  return "auto";
}

/**
 * Resolve a CLI to a real executable, unwrapping Windows shims.
 *
 * `where pi` returns `pi.cmd`, and Node cannot spawn a `.cmd` without a shell.
 * Rather than invoke `cmd.exe` (and re-introduce quoting hell for flags), the
 * shim is read: npm/pnpm shims contain either a direct `.exe` or a
 * `node "<entry>.js"` line, both of which spawn cleanly.
 *
 * @param {string} name
 * @returns {Promise<{ command: string, prefix: string[], source: string } | null>}
 */
export async function resolveCli(name) {
  const candidates = await whichAll(name);
  if (candidates.length === 0) return null;

  // Prefer a genuine executable.
  for (const candidate of candidates) {
    if (/\.exe$/i.test(candidate) && fs.existsSync(candidate)) {
      return { command: candidate, prefix: [], source: candidate };
    }
  }

  for (const candidate of candidates) {
    if (!/\.(cmd|bat)$/i.test(candidate)) continue;
    const unwrapped = unwrapWindowsShim(candidate);
    if (unwrapped) return unwrapped;
  }

  // A POSIX-style entry point (sh script) works on Unix; on Windows it does not.
  for (const candidate of candidates) {
    if (process.platform !== "win32" && fs.existsSync(candidate)) {
      return { command: candidate, prefix: [], source: candidate };
    }
  }

  return { command: name, prefix: [], source: `unresolved:${candidates[0]}` };
}

/**
 * @param {string} shim
 * @returns {{ command: string, prefix: string[], source: string } | null}
 */
function unwrapWindowsShim(shim) {
  let text = "";
  try {
    text = fs.readFileSync(shim, "utf8");
  } catch {
    return null;
  }
  const dir = path.dirname(shim);

  // pnpm/npm bin shims: a quoted absolute path to a real .exe
  const exe = text.match(/"([^"]+\.exe)"/i);
  if (exe) {
    const resolved = exe[1]
      .replace(/%dp0%?/i, dir)
      .replace(/%~dp0/gi, `${dir}${path.sep}`)
      .replace(/\$basedir/g, dir);
    if (fs.existsSync(resolved)) return { command: resolved, prefix: [], source: shim };
  }

  // npm/pnpm shims: a quoted JS entry relative to the shim, invoked by node.
  //   "node" "%~dp0entry.js" %*
  //   "%node%" "%~dp0\entry.js" %*
  for (const match of text.matchAll(/"((?:%~dp0|\$basedir|\.)[^"]+\.(?:js|mjs|cjs))"/gi)) {
    let entry = match[1]
      .replace(/%~dp0/gi, `${dir}${path.sep}`)
      .replace(/^\$basedir/, dir)
      .replace(/^\$\{basedir\}/, dir)
      .replace(/^\.\//, `${dir}${path.sep}`);
    if (!path.isAbsolute(entry)) entry = path.join(dir, entry);
    if (fs.existsSync(entry)) return { command: process.execPath, prefix: [entry], source: shim };
  }

  return null;
}

/**
 * Build the full prompt for a role. Everything the agent needs is in here: it
 * cannot ask follow-up questions, so the prompt has to be complete.
 *
 * @param {{ role: string, task: string, cwd: string, context?: string, extra?: string }} options
 */
export function buildAgentPrompt({ role, task, cwd, context = "", extra = "" }) {
  const agent = getAgent(role);
  if (!agent) throw new Error(`Unknown agent role: ${role}`);
  const paths = uiPaths(cwd);
  const readOnly = NO_SOURCE_EDIT_ROLES.has(agent.id);

  const lines = [];
  lines.push(agent.body);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("# Run context");
  lines.push("");
  lines.push(`- Project root: \`${cwd}\``);
  lines.push(`- Role: \`${agent.name}\` (${agent.id})`);
  lines.push(`- Mode: ${readOnly ? "READ-ONLY — do not modify source files" : "write allowed inside the task scope"}`);
  lines.push(`- Shared protocol: \`${paths.dir}\``);
  lines.push("- This is a non-interactive run. There is no human to answer questions. Never ask one; decide, act, and record the decision in `.ui/decisions.md`.");
  lines.push("");
  lines.push("## Files on the blackboard");
  lines.push("");
  lines.push(`- \`.ui/project.json\` — stack, scripts, gate config`);
  lines.push(`- \`.ui/context.md\` — the map (Scout)`);
  lines.push(`- \`.ui/audit.json\` — measured defects (Auditor)`);
  lines.push(`- \`.ui/plan.md\` — the task queue`);
  lines.push(`- \`.ui/log.md\` — what already happened, append-only`);
  lines.push(`- \`.ui/decisions.md\` — decisions already made`);
  lines.push(`- \`.ui/gate/last.json\` — last gate artifact (JSON)`);
  lines.push("");
  lines.push("## The gate");
  lines.push("");
  lines.push("`ui-anything` is installed globally and from this package:");
  lines.push("");
  lines.push("```bash");
  lines.push(`node "${path.join(PACKAGE_ROOT, "bin", "ui-anything.mjs")}" gate`);
  lines.push("```");
  lines.push("");
  lines.push("It prints PASS/FAIL/SKIP lines with `file:line` findings. Never invent results;");
  lines.push("never claim a check passed without running it. `--json` emits the artifact.");
  lines.push("");

  if (context.trim()) {
    lines.push("## Inherited context");
    lines.push("");
    lines.push(tail(context.trim(), 20_000));
    lines.push("");
  }

  lines.push("## Task");
  lines.push("");
  lines.push(task.trim());
  lines.push("");

  if (extra.trim()) {
    lines.push("## Additional instructions");
    lines.push("");
    lines.push(extra.trim());
    lines.push("");
  }

  lines.push("## Final rule");
  lines.push("");
  lines.push(
    readOnly
      ? "Do not edit source files. Write only your protocol output file, then stop."
      : "Touch only what this task needs. Run the gate before claiming success. Then stop.",
  );
  return lines.join("\n");
}

/**
 * @param {{
 *   role: string,
 *   task: string,
 *   cwd?: string,
 *   runner?: string,
 *   model?: string | null,
 *   timeoutMs?: number,
 *   context?: string,
 *   extra?: string,
 *   stream?: boolean,
 *   unsafe?: boolean,
 *   dryRun?: boolean,
 * }} options
 * @returns {Promise<AgentRunResult>}
 */
export async function runAgent(options) {
  const cwd = options.cwd ?? process.cwd();
  const agent = getAgent(options.role);
  if (!agent) throw new Error(`Unknown agent role: ${options.role}`);

  const prompt = buildAgentPrompt({
    role: agent.id,
    task: options.task,
    cwd,
    context: options.context,
    extra: options.extra,
  });

  const agentDir = path.join(uiPaths(cwd).dir, "agents");
  ensureDir(agentDir);
  const promptFile = path.join(agentDir, `${agent.id}.prompt.md`);
  writeText(promptFile, `${prompt}\n`);

  const requested = options.runner ?? defaultRunner(cwd);
  const runner = requested === "auto" ? await pickAvailableRunner() : requested;

  if (runner === "print" || options.dryRun) {
    return {
      ok: true,
      role: agent.id,
      runner: "print",
      output: prompt,
      code: 0,
      durationMs: 0,
      promptFile,
      command: "(print)",
    };
  }

  const plan = await buildCommand(runner, { agent, model: options.model ?? null, unsafe: Boolean(options.unsafe) });
  if (!plan) {
    return {
      ok: false,
      role: agent.id,
      runner,
      output: "",
      code: null,
      durationMs: 0,
      promptFile,
      command: "",
      error: `agent runner \`${runner}\` is not installed or not supported on this platform`,
    };
  }

  const result = await run(plan.command, [...plan.prefix, ...plan.args], {
    cwd,
    input: prompt,
    timeoutMs: options.timeoutMs ?? 20 * 60_000,
    stream: options.stream === true,
  });

  const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
  const spawnError = result.spawnError;
  return {
    ok: result.code === 0 && !spawnError,
    role: agent.id,
    runner,
    output,
    code: result.code,
    durationMs: result.durationMs,
    promptFile,
    command: [plan.command, ...plan.prefix, ...plan.args].join(" "),
    ...(spawnError
      ? { error: `could not start ${runner}: ${spawnError}` }
      : result.code !== 0
        ? { error: `${runner} exited with code ${result.code}` }
        : {}),
  };
}

/**
 * Choose the first harness that is actually installed.
 * @returns {Promise<string>}
 */
export async function pickAvailableRunner() {
  for (const candidate of ["pi", "claude", "opencode", "codex"]) {
    const resolved = await resolveCli(candidate);
    if (resolved) return candidate;
  }
  return "print";
}

/**
 * @param {string} runner
 * @param {{ agent: import("./registry.mjs").AgentDefinition, model: string | null, unsafe: boolean }} options
 */
async function buildCommand(runner, { agent, model, unsafe }) {
  const hardReadOnly = HARD_READ_ONLY_ROLES.has(agent.id);
  const tools = agent.tools.length > 0 ? agent.tools : ["read", "grep", "find", "ls", "bash", "edit", "write"];

  if (runner === "generic") {
    const command = process.env.UI_ANYTHING_AGENT_CMD;
    if (!command) return null;
    return { command, prefix: [], args: (process.env.UI_ANYTHING_AGENT_ARGS ?? "").split(/\s+/).filter(Boolean) };
  }

  const resolved = await resolveCli(runner);
  if (!resolved) return null;

  if (runner === "pi") {
    const args = ["--print", "--no-session"];
    if (model) args.push("--model", model);
    args.push("--tools", toolNamesFor(agent.tools.length ? agent.tools : tools, "pi").join(","));
    return { ...resolved, args };
  }

  if (runner === "claude") {
    const args = ["-p", "--output-format", "text"];
    if (model) args.push("--model", model);
    args.push("--permission-mode", hardReadOnly ? "plan" : "acceptEdits");
    args.push("--allowedTools", toolNamesFor(tools, "claude").join(","));
    if (unsafe) args.push("--dangerously-skip-permissions");
    return { ...resolved, args };
  }

  if (runner === "codex") {
    const args = ["exec", "--skip-git-repo-check"];
    if (hardReadOnly) args.push("--sandbox", "read-only");
    else if (unsafe) args.push("--dangerously-bypass-approvals-and-sandbox");
    else args.push("--full-auto");
    if (model) args.push("-m", model);
    args.push("-");
    return { ...resolved, args };
  }

  if (runner === "opencode") {
    const args = ["run", "--auto"];
    if (model) args.push("--model", model);
    return { ...resolved, args };
  }

  return null;
}

/**
 * @param {string[]} tools
 * @param {"pi" | "claude" | "opencode" | "codex"} harness
 */
function toolNamesFor(tools, harness) {
  const map = {
    pi: { read: "read", grep: "grep", find: "find", ls: "ls", bash: "bash", edit: "edit", write: "write" },
    claude: { read: "Read", grep: "Grep", find: "Glob", ls: "Bash", bash: "Bash", edit: "Edit", write: "Write" },
    opencode: { read: "read", grep: "grep", find: "glob", ls: "list", bash: "bash", edit: "edit", write: "write" },
    codex: { read: "read", grep: "grep", find: "find", ls: "ls", bash: "bash", edit: "edit", write: "write" },
  }[harness];
  return [...new Set(tools.map((tool) => map[tool]).filter(Boolean))];
}
