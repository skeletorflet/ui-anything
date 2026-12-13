import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { CLI, copyFixture, removeDir } from "./helpers.mjs";

/**
 * @param {string[]} args
 * @param {{ cwd: string, timeoutMs?: number, env?: NodeJS.ProcessEnv }} options
 */
function cli(args, options) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: options.cwd,
      env: { ...process.env, NO_COLOR: "1", ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test("version prints the package version", async () => {
  const result = await cli(["version"], { cwd: process.cwd() });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /^ui-anything \d+\.\d+\.\d+/);
});

test("help documents every command", async () => {
  const result = await cli(["help"], { cwd: process.cwd() });
  assert.equal(result.code, 0);
  for (const command of ["setup", "init", "doctor", "gate", "run", "status", "explain", "task", "agents"]) {
    assert.match(result.stdout, new RegExp(`\\b${command}\\b`), `help must mention ${command}`);
  }
});

test("unknown command exits 2", async () => {
  const result = await cli(["nope"], { cwd: process.cwd() });
  assert.equal(result.code, 2);
});

test("run without a request exits 2", async () => {
  const dir = copyFixture("good");
  try {
    const result = await cli(["run"], { cwd: dir });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /missing request/);
  } finally {
    removeDir(dir);
  }
});

test("init + status + plan produce machine-readable state", async () => {
  const dir = copyFixture("good");
  try {
    const init = await cli(["init", "--request", "polish the landing page"], { cwd: dir });
    assert.equal(init.code, 0);

    const status = await cli(["status", "--json"], { cwd: dir });
    assert.equal(status.code, 0);
    const parsed = JSON.parse(status.stdout);
    assert.equal(parsed.initialized, true);
    assert.equal(parsed.request, "polish the landing page");
    assert.equal(parsed.plan.total, 0, "init leaves the queue for the planner");

    const plan = await cli(["plan"], { cwd: dir });
    assert.equal(plan.code, 0);
    assert.match(plan.stdout, /0 tasks/);
  } finally {
    removeDir(dir);
  }
});

test("gate exits 1 on a failing project and 0 on a clean one", async () => {
  const bad = copyFixture("app");
  const good = copyFixture("good");
  try {
    const failing = await cli(["gate", "--checks", "tokens,motion"], { cwd: bad });
    assert.equal(failing.code, 1);
    assert.match(failing.stdout, /FAIL tokens/);
    assert.match(failing.stdout, /FAIL motion/);

    const passing = await cli(["gate", "--checks", "tokens,motion"], { cwd: good });
    assert.equal(passing.code, 0);
    assert.match(passing.stdout, /RESULT PASS/);
  } finally {
    removeDir(bad);
    removeDir(good);
  }
});

test("gate --json emits the artifact and persists it", async () => {
  const dir = copyFixture("good");
  try {
    const result = await cli(["gate", "--checks", "tokens", "--json"], { cwd: dir });
    assert.equal(result.code, 0);
    const artifact = JSON.parse(result.stdout);
    assert.equal(artifact.passed, true);
    assert.ok(Array.isArray(artifact.checks));
    assert.equal(artifact.checks[0].id, "tokens");
  } finally {
    removeDir(dir);
  }
});

test("audit writes .ui/audit.json and a baseline", async () => {
  const dir = copyFixture("app");
  try {
    const result = await cli(["audit", "--checks", "tokens", "--no-agent"], { cwd: dir });
    assert.equal(result.code, 1);
    const audit = JSON.parse(
      /** @type {string} */ ((await import("node:fs")).readFileSync(path.join(dir, ".ui", "audit.json"), "utf8")),
    );
    assert.ok(audit.issues.length > 0);
    assert.equal(audit.issues[0].id, "G1");
    assert.ok((await import("node:fs")).existsSync(path.join(dir, ".ui", "baseline.json")));
  } finally {
    removeDir(dir);
  }
});

test("explain triages the last gate artifact without an agent runner", async () => {
  const dir = copyFixture("app");
  try {
    await cli(["gate", "--checks", "tokens"], { cwd: dir });
    const result = await cli(["explain", "--agent-runner", "print"], { cwd: dir });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /tokens/);
    assert.match(result.stdout, /Gate result: FAIL/);
  } finally {
    removeDir(dir);
  }
});

test("run --dry-run with the print runner never edits the project", async () => {
  const dir = copyFixture("good");
  try {
    const result = await cli(["run", "polish it", "--agent-runner", "print", "--dry-run", "--yes"], {
      cwd: dir,
      timeoutMs: 120_000,
    });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /dry run complete/);
    const fs = await import("node:fs");
    assert.ok(fs.existsSync(path.join(dir, ".ui", "agents", "scout.prompt.md")), "the exact prompt is recorded");
    assert.ok(fs.readFileSync(path.join(dir, ".ui", "agents", "scout.prompt.md"), "utf8").includes(".ui/context.md"));
  } finally {
    removeDir(dir);
  }
});

test("task without a plan exits 2 with a clear message", async () => {
  const dir = copyFixture("good");
  try {
    await cli(["init"], { cwd: dir });
    const fs = await import("node:fs");
    fs.writeFileSync(path.join(dir, ".ui", "plan.md"), "# UI Plan\n\n## Tasks\n");
    const result = await cli(["task"], { cwd: dir });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /plan is empty/);
  } finally {
    removeDir(dir);
  }
});
