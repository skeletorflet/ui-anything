import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runLoop } from "../src/loop.mjs";
import { readPlan } from "../src/protocol.mjs";
import { copyFixture, removeDir, FIXTURES, REPO_ROOT } from "./helpers.mjs";
import { resolveModule } from "../src/gate/browser.mjs";

const playwright = resolveModule("playwright", [REPO_ROOT]);
const skip = !playwright ? "playwright is not installed" : false;

/**
 * The loop, end to end, with a deterministic stand-in agent.
 *
 * This is the test that would catch a broken phase hand-off, a plan that the
 * parser rejects, a retry that loses gate feedback, or a report that never gets
 * written. It spends no model tokens.
 */
test("run converges: scout → audit → plan → task → gate → report", { skip, timeout: 300_000 }, async () => {
  const dir = copyFixture("app");
  const port = 4202;
  const previousPort = process.env.PORT;
  const previousCmd = process.env.UI_ANYTHING_AGENT_CMD;
  const previousArgs = process.env.UI_ANYTHING_AGENT_ARGS;
  const previousGood = process.env.UI_ANYTHING_TEST_GOOD;

  process.env.PORT = String(port);
  process.env.UI_ANYTHING_AGENT_CMD = process.execPath;
  process.env.UI_ANYTHING_AGENT_ARGS = path.join(FIXTURES, "agent-stub.mjs");
  process.env.UI_ANYTHING_TEST_GOOD = path.join(FIXTURES, "good");

  try {
    const result = await runLoop({
      cwd: dir,
      request: "align the page with the design system",
      runner: "generic",
      // The gate needs to reach the fixture server; `init` happens inside runLoop.
      // The stub rewrites the page; the gate boots it through `npm run dev`.
      maxTasks: 1,
      fast: false,
    });

    assert.equal(result.ok, true, "the loop must not report success without a passing gate");
    assert.equal(result.gate.passed, true);
    const plan = readPlan(dir).plan;
    assert.equal(plan.tasks.length, 1);
    assert.equal(plan.tasks[0].id, "T1");
    assert.equal(plan.tasks[0].status, "done", `task status was ${plan.tasks[0].status}`);
    assert.ok(fs.existsSync(path.join(dir, ".ui", "context.md")));
    assert.ok(fs.existsSync(path.join(dir, ".ui", "report.md")));
    const report = fs.readFileSync(path.join(dir, ".ui", "report.md"), "utf8");
    assert.match(report, /# UI Upgrade Report/);
    assert.match(report, /\| Gate score \|/);
    assert.match(report, /Result: \d+\/100/);

    const log = fs.readFileSync(path.join(dir, ".ui", "log.md"), "utf8");
    assert.match(log, /scout/);
    assert.match(log, /planner/);
    assert.match(log, /T1/);
  } finally {
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
    if (previousCmd === undefined) delete process.env.UI_ANYTHING_AGENT_CMD;
    else process.env.UI_ANYTHING_AGENT_CMD = previousCmd;
    if (previousArgs === undefined) delete process.env.UI_ANYTHING_AGENT_ARGS;
    else process.env.UI_ANYTHING_AGENT_ARGS = previousArgs;
    if (previousGood === undefined) delete process.env.UI_ANYTHING_TEST_GOOD;
    else process.env.UI_ANYTHING_TEST_GOOD = previousGood;
    removeDir(dir);
  }
});

test("a failing implementer is retried with gate feedback and then marked failed", { skip, timeout: 300_000 }, async () => {
  const dir = copyFixture("app");
  const port = 4203;
  const previousPort = process.env.PORT;
  const previousCmd = process.env.UI_ANYTHING_AGENT_CMD;
  const previousArgs = process.env.UI_ANYTHING_AGENT_ARGS;

  process.env.PORT = String(port);
  process.env.UI_ANYTHING_AGENT_CMD = process.execPath;
  // A stub that writes a plan but never fixes anything.
  process.env.UI_ANYTHING_AGENT_ARGS = path.join(FIXTURES, "agent-stub-noop.mjs");

  try {
    const result = await runLoop({
      cwd: dir,
      request: "do nothing useful",
      runner: "generic",
      maxTasks: 1,
    });
    const plan = readPlan(dir).plan;
    assert.equal(plan.tasks[0].status, "failed");
    assert.equal(result.ok, false);
    assert.equal(plan.tasks[0].notes.length, 2, "one note per failed attempt");
    assert.match(fs.readFileSync(path.join(dir, ".ui", "report.md"), "utf8"), /failed/);
  } finally {
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
    if (previousCmd === undefined) delete process.env.UI_ANYTHING_AGENT_CMD;
    else process.env.UI_ANYTHING_AGENT_CMD = previousCmd;
    if (previousArgs === undefined) delete process.env.UI_ANYTHING_AGENT_ARGS;
    else process.env.UI_ANYTHING_AGENT_ARGS = previousArgs;
    removeDir(dir);
  }
});
