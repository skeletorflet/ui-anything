/**
 * Harness installer.
 *
 * Same canonical assets, four dialects. Installs are idempotent, recorded in a
 * manifest so `--uninstall` can remove exactly what was added, and never touch
 * user files outside the managed block.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { ASSETS, HARNESSES, allHarnesses, uiPaths } from "./paths.mjs";
import { listAgents, renderAgentFile } from "./agents/registry.mjs";
import { ensureDir, exists, readText, walk, writeText, which } from "./util.mjs";
import { parseFrontmatter } from "./agents/registry.mjs";

const MARK_START = "<!-- ui-anything:start -->";
const MARK_END = "<!-- ui-anything:end -->";
const MANIFEST = ".ui-anything.json";

export const PROMPT_FILES = ["ui.md", "ui-audit.md", "ui-fix.md", "ui-status.md"];

/**
 * @typedef {{ path: string, content: string, kind: "skill" | "agent" | "prompt" | "extension" | "block" | "manifest" }} InstallFile
 */

/**
 * Build the install plan without touching disk.
 * @param {{ cwd?: string, harnesses?: string[], scope?: "user" | "project", force?: boolean }} [options]
 * @returns {{ harness: string, label: string, base: string, skipped?: string, files: InstallFile[] }[]}
 */
export function planSetup(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const scope = options.scope ?? "user";
  const requested = options.harnesses?.length ? options.harnesses : allHarnesses().map((harness) => harness.id);
  const plans = [];

  for (const id of requested) {
    const target = HARNESSES[id];
    if (!target) continue;
    const base = target.base(scope, cwd);
    /** @type {InstallFile[]} */
    const files = [];

    const agents = listAgents();
    for (const agent of agents) {
      files.push({
        path: path.join(base, target.agentsDir, `${agent.name}.md`),
        content: renderAgentFile(agent, /** @type {any} */ (id)),
        kind: "agent",
      });
    }

    for (const file of walk(ASSETS.skill).filter((entry) => fs.statSync(entry).isFile())) {
      const relative = path.relative(ASSETS.skill, file);
      files.push({
        path: path.join(base, target.skillDir, relative),
        content: readText(file) ?? "",
        kind: "skill",
      });
    }

    for (const name of PROMPT_FILES) {
      const source = readText(path.join(ASSETS.prompts, name));
      if (source == null) continue;
      files.push({
        path: path.join(base, target.promptsDir, name),
        content: renderPrompt(source, /** @type {any} */ (id)),
        kind: "prompt",
      });
    }

    if (id === "pi") {
      files.push({
        path: path.join(base, "extensions", "ui-anything.ts"),
        content: readText(ASSETS.piExtension) ?? "",
        kind: "extension",
      });
    }

    const instructionsFile = instructionTarget(id, scope, { base, cwd });
    if (instructionsFile) {
      files.push({ path: instructionsFile, content: instructionsBlock(), kind: "block" });
    }

    files.push({
      path: path.join(base, MANIFEST),
      content: "",
      kind: "manifest",
    });

    plans.push({ harness: id, label: target.label, base, files });
  }

  return plans;
}

/**
 * @param {string} harness
 * @param {"user" | "project"} scope
 * @param {{ base: string, cwd: string }} context
 */
function instructionTarget(harness, scope, context) {
  if (harness === "claude") return path.join(scope === "user" ? context.base : context.cwd, "CLAUDE.md");
  if (harness === "pi") return scope === "project" ? path.join(context.cwd, "AGENTS.md") : null;
  if (harness === "opencode") return path.join(scope === "user" ? context.base : context.cwd, "AGENTS.md");
  if (harness === "codex") return path.join(scope === "user" ? context.base : context.cwd, "AGENTS.md");
  return null;
}

/**
 * @param {InstallFile[]} files
 * @returns {InstallFile[]}
 */
function withManifest(files) {
  const owned = files.filter((file) => file.kind !== "manifest" && file.kind !== "block").map((file) => file.path);
  const blocks = files.filter((file) => file.kind === "block").map((file) => file.path);
  const manifest = files.find((file) => file.kind === "manifest");
  if (manifest) {
    manifest.content = `${JSON.stringify(
      { version: 1, installedAt: new Date().toISOString(), files: owned, blocks },
      null,
      2,
    )}\n`;
  }
  return files;
}

/**
 * @param {{ cwd?: string, harnesses?: string[], scope?: "user" | "project", dryRun?: boolean }} [options]
 */
export async function applySetup(options = {}) {
  const plans = planSetup(options);
  /** @type {Array<{ harness: string, base: string, written: number, unchanged: number, dryRun: boolean, files: string[] }>} */
  const results = [];

  for (const plan of plans) {
    const files = withManifest(plan.files);
    let written = 0;
    let unchanged = 0;
    const touched = [];

    for (const file of files) {
      if (file.kind === "block") {
        const existing = readText(file.path) ?? "";
        const next = applyManagedBlock(existing, file.content);
        if (next === existing) unchanged += 1;
        else {
          if (!options.dryRun) writeText(file.path, next);
          written += 1;
          touched.push(file.path);
        }
        continue;
      }

      const existing = readText(file.path);
      if (existing === file.content) {
        unchanged += 1;
        continue;
      }
      if (!options.dryRun) writeText(file.path, file.content);
      written += 1;
      touched.push(file.path);
    }

    results.push({
      harness: plan.harness,
      base: plan.base,
      written,
      unchanged,
      dryRun: Boolean(options.dryRun),
      files: touched,
    });
  }

  return results;
}

/**
 * Remove exactly what a previous `setup` installed.
 * @param {{ cwd?: string, harnesses?: string[], scope?: "user" | "project" }} [options]
 */
export async function uninstallSetup(options = {}) {
  const scope = options.scope ?? "user";
  const cwd = options.cwd ?? process.cwd();
  const requested = options.harnesses?.length ? options.harnesses : allHarnesses().map((harness) => harness.id);
  /** @type {Array<{ harness: string, removed: string[] }>} */
  const results = [];

  for (const id of requested) {
    const target = HARNESSES[id];
    if (!target) continue;
    const base = target.base(scope, cwd);
    const manifestPath = path.join(base, MANIFEST);
    const manifest = (() => {
      try {
        return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch {
        return null;
      }
    })();
    const removed = [];

    for (const file of manifest?.files ?? []) {
      try {
        fs.rmSync(file, { force: true });
        removed.push(file);
      } catch {
        /* ignore */
      }
    }
    fs.rmSync(manifestPath, { force: true });

    const blockFiles = new Set([...(manifest?.blocks ?? []), ...(instructionTarget(id, scope, { base, cwd }) ? [/** @type {string} */ (instructionTarget(id, scope, { base, cwd }))] : [])]);
    for (const file of blockFiles) {
      const text = readText(file);
      if (text == null || !text.includes(MARK_START)) continue;
      const stripped = removeManagedBlock(text);
      if (stripped.trim() === "") fs.rmSync(file, { force: true });
      else writeText(file, stripped);
      removed.push(file);
    }

    results.push({ harness: id, removed });
  }

  return results;
}

/**
 * Replace or append a managed block. Pure, so it is testable.
 * @param {string} existing
 * @param {string} block  body, without markers
 */
export function applyManagedBlock(existing, block) {
  const wrapped = `${MARK_START}\n${block.trim()}\n${MARK_END}`;
  const start = existing.indexOf(MARK_START);
  const end = existing.indexOf(MARK_END);
  if (start !== -1 && end !== -1 && end > start) {
    return `${existing.slice(0, start)}${wrapped}${existing.slice(end + MARK_END.length)}`;
  }
  if (existing.trim() === "") return `${wrapped}\n`;
  return `${existing.replace(/\s+$/, "")}\n\n${wrapped}\n`;
}

/**
 * @param {string} existing
 */
export function removeManagedBlock(existing) {
  const start = existing.indexOf(MARK_START);
  const end = existing.indexOf(MARK_END);
  if (start === -1 || end === -1) return existing;
  return `${existing.slice(0, start)}${existing.slice(end + MARK_END.length)}`.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/** The instructions injected into AGENTS.md / CLAUDE.md. */
export function instructionsBlock() {
  return [
    "## UI work (ui-anything)",
    "",
    "This repository uses [ui-anything](https://github.com/skeletorflet/ui-anything) for UI/UX work.",
    "",
    "Before changing anything visual:",
    "",
    "1. Read `.ui/context.md`, `.ui/audit.json`, `.ui/plan.md`, `.ui/decisions.md`.",
    "2. Run `ui-anything gate` and treat its output as the definition of done.",
    "3. Never hardcode colors, spacing, radii or shadows outside `.ui/tokens.json` / the token layer.",
    "4. Animate `transform`/`opacity` only, and honour `prefers-reduced-motion`.",
    "5. One plan task per diff.",
    "",
    "```bash",
    'ui-anything run "<what to improve>"   # full loop',
    "ui-anything gate                     # measure only",
    "ui-anything status                   # queue + last score",
    "ui-anything explain                  # triage the last failure",
    "```",
  ].join("\n");
}

/**
 * Render a canonical prompt template into a harness command file.
 * @param {string} source
 * @param {"pi" | "claude" | "opencode" | "codex"} harness
 */
export function renderPrompt(source, harness) {
  const { data, body } = parseFrontmatter(source);
  const description = data.description ?? "ui-anything command";
  const hint = data["argument-hint"] ?? "";
  const text = body.trim();

  if (harness === "codex") {
    return [`# ${description}`, "", text, ""].join("\n");
  }
  if (harness === "opencode") {
    return ["---", `description: ${JSON.stringify(description)}`, "agent: build", "---", "", text, ""].join("\n");
  }
  if (harness === "claude") {
    return [
      "---",
      `description: ${JSON.stringify(description)}`,
      ...(hint ? [`argument-hint: ${JSON.stringify(hint)}`] : []),
      "allowed-tools: Bash, Read, Edit, Write, Grep, Glob", 
      "---",
      "",
      text,
      "",
    ].join("\n");
  }
  return ["---", `description: ${JSON.stringify(description)}`, ...(hint ? [`argument-hint: ${JSON.stringify(hint)}`] : []), "---", "", text, ""].join("\n");
}

/**
 * Is this harness present on the machine?
 * @param {string} id
 */
export async function harnessInstalled(id) {
  if (id === "pi") return Boolean((await which("pi")) || exists(path.join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".pi")));
  if (id === "claude") return Boolean((await which("claude")) || exists(path.join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".claude")));
  if (id === "opencode") return Boolean((await which("opencode")) || exists(path.join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".config", "opencode")));
  if (id === "codex") return Boolean((await which("codex")) || exists(path.join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".codex")));
  return false;
}

export { uiPaths, ensureDir };
