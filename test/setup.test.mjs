import test from "node:test";
import assert from "node:assert/strict";
import { appendTaskNote } from "../src/plan.mjs";
import {
  applyManagedBlock,
  instructionsBlock,
  planSetup,
  removeManagedBlock,
  renderPrompt,
  uninstallSetup,
  applySetup,
} from "../src/setup.mjs";
import { listAgents, parseFrontmatter, renderAgentFile, toolNames } from "../src/agents/registry.mjs";
import { copyFixture, removeDir, REPO_ROOT } from "./helpers.mjs";
import { readText } from "../src/util.mjs";
import fs from "node:fs";
import path from "node:path";

test("managed block is inserted once and replaced in place", () => {
  const once = applyManagedBlock("# My project\n\nSome rules.\n", "## UI work\n- gate");
  assert.equal(once.indexOf("<!-- ui-anything:start -->"), once.lastIndexOf("<!-- ui-anything:start -->"));
  const twice = applyManagedBlock(once, "## UI work\n- updated");
  assert.equal(twice.indexOf("<!-- ui-anything:start -->"), twice.lastIndexOf("<!-- ui-anything:start -->"));
  assert.match(twice, /- updated/);
  assert.doesNotMatch(twice, /- gate/);
  assert.equal(removeManagedBlock(twice).trim(), "# My project\n\nSome rules.");
});

test("managed block round-trips an empty file", () => {
  const block = applyManagedBlock("", "hello");
  assert.match(block, /hello/);
  assert.equal(removeManagedBlock(block).trim(), "");
});

test("the instructions block mentions the gate and the blackboard", () => {
  const block = instructionsBlock();
  assert.match(block, /ui-anything gate/);
  assert.match(block, /\.ui\/plan\.md/);
  assert.match(block, /prefers-reduced-motion/);
});

test("eight agent roles are present with tools and descriptions", () => {
  const agents = listAgents();
  assert.equal(agents.length, 8);
  const ids = agents.map((agent) => agent.id).sort();
  assert.deepEqual(ids, ["auditor", "design-system", "gate", "implementer", "motion", "planner", "scout", "ux"]);
  for (const agent of agents) {
    assert.ok(agent.description.length > 20, `${agent.id} needs a description`);
    assert.ok(agent.tools.length > 0, `${agent.id} needs tools`);
    assert.ok(agent.body.length > 200, `${agent.id} needs a real prompt`);
  }
});

test("frontmatter parser handles quotes and comments", () => {
  const { data, body } = parseFrontmatter('---\nname: x\ndescription: "a: b"\n---\n\nBody\n');
  assert.equal(data.name, "x");
  assert.equal(data.description, "a: b");
  assert.equal(body.trim(), "Body");
});

test("tool names translate per harness", () => {
  assert.deepEqual(toolNames(["read", "find"], "claude"), ["Read", "Glob"]);
  assert.deepEqual(toolNames(["read", "find"], "opencode"), ["read", "glob"]);
  assert.deepEqual(toolNames(["read", "find"], "pi"), ["read", "find"]);
});

test("agent files render valid frontmatter per harness", () => {
  const scout = /** @type {any} */ (listAgents().find((agent) => agent.id === "scout"));
  const claude = renderAgentFile(scout, "claude");
  assert.match(claude, /^---\nname: ui-scout\n/);
  assert.match(claude, /tools: Read, Grep, Glob, Bash/);

  const opencode = renderAgentFile(scout, "opencode");
  assert.match(opencode, /mode: subagent/);
  assert.match(opencode, /"read":true/);
});

test("prompt templates render per harness dialect", () => {
  const source = readText(path.join(REPO_ROOT, "prompts", "ui.md"));
  assert.ok(source);
  const claude = renderPrompt(/** @type {string} */ (source), "claude");
  assert.match(claude, /allowed-tools/);
  const opencode = renderPrompt(/** @type {string} */ (source), "opencode");
  assert.match(opencode, /agent: build/);
  const codex = renderPrompt(/** @type {string} */ (source), "codex");
  assert.doesNotMatch(codex, /^---/);
});

test("planSetup writes agents, skill, prompts, extension and manifest per harness", () => {
  const plans = planSetup({ harnesses: ["pi", "claude", "opencode", "codex"], scope: "project", cwd: "/tmp/project" });
  assert.equal(plans.length, 4);
  for (const plan of plans) {
    assert.ok(plan.files.some((file) => file.kind === "skill" && file.path.endsWith("SKILL.md")));
    assert.equal(plan.files.filter((file) => file.kind === "agent").length, 8);
    assert.ok(plan.files.some((file) => file.kind === "prompt"));
    assert.ok(plan.files.some((file) => file.kind === "manifest"));
  }
  const pi = plans.find((plan) => plan.harness === "pi");
  assert.ok(pi?.files.some((file) => file.path.split(path.sep).slice(-2).join("/") === "extensions/ui-anything.ts"));
});

test("setup then uninstall leaves the repo as it was", async () => {
  const dir = copyFixture("good");
  try {
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "# House rules\n");
    const before = readText(path.join(dir, "AGENTS.md"));
    await applySetup({ harnesses: ["claude", "pi"], scope: "project", cwd: dir });
    const agentsFile = readText(path.join(dir, "AGENTS.md"));
    assert.match(agentsFile, /ui-anything/);
    assert.match(agentsFile, /# House rules/, "existing content is preserved");
    assert.ok(fs.existsSync(path.join(dir, ".claude", "agents", "ui-scout.md")));
    assert.ok(fs.existsSync(path.join(dir, ".claude", "commands", "ui.md")));

    await uninstallSetup({ harnesses: ["claude", "pi"], scope: "project", cwd: dir });
    assert.equal(readText(path.join(dir, "AGENTS.md")), before);
    assert.equal(fs.existsSync(path.join(dir, ".claude", "agents", "ui-scout.md")), false);
  } finally {
    removeDir(dir);
  }
});

test("appendTaskNote does not duplicate tasks", () => {
  const plan = "## Tasks\n\n- [ ] T1 — A\n  - done: x\n";
  const next = appendTaskNote(plan, "T1", "note");
  assert.equal((next.match(/T1/g) ?? []).length, 1);
});
