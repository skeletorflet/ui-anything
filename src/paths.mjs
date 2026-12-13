/**
 * Where things live.
 *
 * ui-anything keeps two kinds of state apart on purpose:
 *   1. `.ui/` inside the target project — the shared blackboard agents talk
 *      through. Committed, human-readable, harness agnostic.
 *   2. harness config directories — installed skills/agents/prompts.
 */

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import os from "node:os";

/** Root of this package (works from ESM and from a global npm install). */
export const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/** Directory name of the shared blackboard. */
export const UI_DIR_NAME = ".ui";

/**
 * @param {string} cwd
 * @returns {string}
 */
export function uiDir(cwd = process.cwd()) {
  return path.join(cwd, UI_DIR_NAME);
}

/**
 * Canonical files of the `.ui/` protocol.
 * @param {string} cwd
 */
export function uiPaths(cwd = process.cwd()) {
  const dir = uiDir(cwd);
  return {
    dir,
    project: path.join(dir, "project.json"),
    state: path.join(dir, "state.json"),
    context: path.join(dir, "context.md"),
    audit: path.join(dir, "audit.json"),
    baseline: path.join(dir, "baseline.json"),
    tokens: path.join(dir, "tokens.json"),
    plan: path.join(dir, "plan.md"),
    log: path.join(dir, "log.md"),
    report: path.join(dir, "report.md"),
    decisions: path.join(dir, "decisions.md"),
    gateDir: path.join(dir, "gate"),
    gateLast: path.join(dir, "gate", "last.json"),
    gateBrowser: path.join(dir, "gate", "browser.json"),
    gateBrowserScript: path.join(dir, "gate", "browser-audit.mjs"),
    gateLighthouse: path.join(dir, "gate", "lighthouse.json"),
  };
}

/**
 * Bundled asset directories shipped with the package.
 */
export const ASSETS = {
  agents: path.join(PACKAGE_ROOT, "agents"),
  prompts: path.join(PACKAGE_ROOT, "prompts"),
  skill: path.join(PACKAGE_ROOT, "skills", "ui-anything"),
  templates: path.join(PACKAGE_ROOT, "templates"),
  piExtension: path.join(PACKAGE_ROOT, "extensions", "pi", "ui-anything.ts"),
  bin: path.join(PACKAGE_ROOT, "bin", "ui-anything.mjs"),
};

/**
 * Harness install targets. `scope: "user"` writes to the home config,
 * `scope: "project"` writes inside the repo so a team shares it.
 * @typedef {Object} HarnessTarget
 * @property {string} id
 * @property {string} label
 * @property {(scope: "user" | "project", cwd: string) => string} base
 * @property {string} skillDir      relative to base
 * @property {string} agentsDir     relative to base
 * @property {string} promptsDir    relative to base
 * @property {string} instructions  file that receives the managed AGENTS block
 * @property {string} commandFormat "pi" | "claude" | "opencode" | "codex"
 */

/** @type {Record<string, HarnessTarget>} */
export const HARNESSES = {
  pi: {
    id: "pi",
    label: "Pi",
    base: (scope, cwd) => (scope === "user" ? path.join(os.homedir(), ".pi", "agent") : path.join(cwd, ".pi")),
    skillDir: "skills/ui-anything",
    agentsDir: "agents",
    promptsDir: "prompts",
    instructions: "AGENTS.md",
    commandFormat: "pi",
  },
  claude: {
    id: "claude",
    label: "Claude Code",
    base: (scope, cwd) => (scope === "user" ? path.join(os.homedir(), ".claude") : path.join(cwd, ".claude")),
    skillDir: "skills/ui-anything",
    agentsDir: "agents",
    promptsDir: "commands",
    instructions: "CLAUDE.md",
    commandFormat: "claude",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    base: (scope, cwd) =>
      scope === "user"
        ? path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "opencode")
        : path.join(cwd, ".opencode"),
    skillDir: "skill/ui-anything",
    agentsDir: "agent",
    promptsDir: "command",
    instructions: "AGENTS.md",
    commandFormat: "opencode",
  },
  codex: {
    id: "codex",
    label: "Codex",
    base: (scope, cwd) =>
      scope === "user" ? path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex")) : path.join(cwd, ".codex"),
    skillDir: "skills/ui-anything",
    agentsDir: "agents",
    promptsDir: "prompts",
    instructions: "AGENTS.md",
    commandFormat: "codex",
  },
};

/** @returns {HarnessTarget[]} */
export function allHarnesses() {
  return Object.values(HARNESSES);
}
