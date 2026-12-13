/**
 * Agent registry — one canonical definition per role, rendered to whatever
 * frontmatter each harness expects.
 *
 * The canonical files in `agents/` are the product. Nothing here calls a model;
 * this module only knows how to read a role and translate it.
 */

import fs from "node:fs";
import path from "node:path";
import { ASSETS } from "../paths.mjs";
import { readText } from "../util.mjs";

/** Canonical tool vocabulary used by every role file. */
export const CANONICAL_TOOLS = ["read", "grep", "find", "ls", "bash", "edit", "write"];

/** Per-harness tool names. Unknown entries are dropped, never guessed. */
const TOOL_NAMES = {
  pi: { read: "read", grep: "grep", find: "find", ls: "ls", bash: "bash", edit: "edit", write: "write" },
  claude: { read: "Read", grep: "Grep", find: "Glob", ls: "Bash", bash: "Bash", edit: "Edit", write: "Write" },
  opencode: { read: "read", grep: "grep", find: "glob", ls: "list", bash: "bash", edit: "edit", write: "write" },
  codex: { read: "read", grep: "grep", find: "find", ls: "ls", bash: "bash", edit: "edit", write: "write" },
};

/**
 * @typedef {Object} AgentDefinition
 * @property {string} id          File stem, e.g. `scout`.
 * @property {string} name        Harness-facing name, e.g. `ui-scout`.
 * @property {string} description
 * @property {string[]} tools     Canonical tool names.
 * @property {string} writes
 * @property {string} reads
 * @property {string} body        Prompt body.
 * @property {string} file
 */

/**
 * @param {{ dir?: string }} [options]
 * @returns {AgentDefinition[]}
 */
export function listAgents(options = {}) {
  const dir = options.dir ?? ASSETS.agents;
  const names = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort();
  return names.map((name) => {
    const file = path.join(dir, name);
    const text = readText(file);
    if (text == null) throw new Error(`Unreadable agent definition: ${file}`);
    const { data, body } = parseFrontmatter(text);
    const id = name.replace(/\.md$/, "");
    return {
      id,
      name: String(data.name ?? `ui-${id}`),
      description: String(data.description ?? ""),
      tools: String(data.tools ?? "")
        .split(",")
        .map((tool) => tool.trim())
        .filter(Boolean),
      writes: String(data.writes ?? ""),
      reads: String(data.reads ?? ""),
      model: data.model ? String(data.model) : null,
      body: body.trim(),
      file,
    };
  });
}

/**
 * @param {string} id  Role id (`scout`) or harness name (`ui-scout`).
 * @returns {AgentDefinition | null}
 */
export function getAgent(id) {
  const agents = listAgents();
  const bare = id.replace(/^ui-/, "");
  return agents.find((agent) => agent.id === bare || agent.name === id || agent.id === id) ?? null;
}

/**
 * Minimal YAML frontmatter parser: `key: value` pairs, comments, quoted values.
 * Deliberately not a YAML dependency — the schema is five flat keys.
 * @param {string} text
 * @returns {{ data: Record<string, string>, body: string }}
 */
export function parseFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---")) return { data: {}, body: normalized };
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return { data: {}, body: normalized };
  const header = normalized.slice(3, end);
  const body = normalized.slice(normalized.indexOf("\n", end + 1) + 1);
  /** @type {Record<string, string>} */
  const data = {};
  for (const line of header.split("\n")) {
    const match = line.match(/^\s*([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    data[match[1]] = value;
  }
  return { data, body };
}

/**
 * Map canonical tools to a harness dialect.
 * @param {string[]} tools
 * @param {"pi" | "claude" | "opencode" | "codex"} harness
 */
export function toolNames(tools, harness) {
  const map = TOOL_NAMES[harness] ?? TOOL_NAMES.pi;
  const mapped = tools.map((tool) => map[tool]).filter(Boolean);
  return [...new Set(mapped)];
}

/**
 * @param {AgentDefinition} agent
 * @param {"pi" | "claude" | "opencode" | "codex"} harness
 */
export function renderAgentFile(agent, harness) {
  const tools = toolNames(agent.tools.length ? agent.tools : CANONICAL_TOOLS, harness);
  const writes = agent.writes ? `\nWrites: ${agent.writes}\nReads: ${agent.reads || "—"}` : "";
  const body = `${agent.body}${writes}`;

  if (harness === "opencode") {
    return [
      "---",
      `description: ${JSON.stringify(agent.description)}`,
      "mode: subagent",
      `tools: ${JSON.stringify(Object.fromEntries(tools.map((tool) => [tool, true])))}`,
      "---",
      "",
      body,
      "",
    ].join("\n");
  }

  if (harness === "codex") {
    // Codex has no subagent primitive; prompts are plain Markdown.
    return [`# ${agent.name}`, "", agent.description, "", body, ""].join("\n");
  }

  return [
    "---",
    `name: ${agent.name}`,
    `description: ${JSON.stringify(agent.description)}`,
    `tools: ${tools.join(", ")}`,
    "---",
    "",
    body,
    "",
  ].join("\n");
}
