import test from "node:test";
import assert from "node:assert/strict";
import { buildAudit, compareAudits, validateAudit } from "../src/audit.mjs";
import { detectStack, describeStack } from "../src/detect.mjs";
import { ensureProject, readPlan, readStatus, readTokens } from "../src/protocol.mjs";
import { copyFixture, removeDir } from "./helpers.mjs";

const GATE = {
  passed: false,
  score: 40,
  failed: ["a11y", "tokens"],
  skipped: ["lint"],
  warned: ["motion"],
  checks: [
    {
      id: "a11y",
      status: "fail",
      summary: "2 violations",
      durationMs: 100,
      findings: [{ severity: "error", rule: "axe:button-name", message: "button has no name", file: "/" }],
      details: { available: true, violations: [{ id: "button-name" }, { id: "image-alt" }] },
    },
    {
      id: "tokens",
      status: "fail",
      summary: "5 hardcoded",
      durationMs: 10,
      findings: [{ severity: "error", rule: "hardcoded-color", message: "Hardcoded color #fff", file: "a.css", line: 2 }],
      details: { hardcoded: 5 },
    },
    {
      id: "fps",
      status: "pass",
      summary: "ok",
      durationMs: 10,
      findings: [],
      details: { samples: [{ p95FrameMs: 18, longTasks: 0 }] },
    },
    { id: "dom", status: "pass", summary: "ok", durationMs: 10, findings: [], details: { metrics: [{ metrics: { uniqueFontFamilies: 3, uniqueRadii: 6 } }] } },
  ],
};

test("buildAudit derives issues and metrics from the gate", () => {
  const audit = buildAudit({ gate: GATE, tokens: { color: { a: "#fff" } }, stack: { framework: { name: "Next.js" } } });
  assert.equal(audit.score, 40);
  assert.ok(audit.issues.length >= 2);
  assert.equal(audit.metrics.axeViolations, 2);
  assert.equal(audit.metrics.hardcodedColors, 5);
  assert.equal(audit.metrics.uniqueFontFamilies, 3);
  assert.equal(audit.metrics.p95FrameMs, 18);
  assert.equal(audit.dimensions.accessibility.issues >= 1, true);
  assert.equal(audit.gate.failed.length, 2);
  assert.ok(audit.summary.includes("a11y"));
});

test("buildAudit on a passing gate has no issues", () => {
  const audit = buildAudit({ gate: { ...GATE, passed: true, score: 100, failed: [], checks: [] } });
  assert.equal(audit.issues.length, 0);
});

test("validateAudit catches corrupted model output", () => {
  assert.deepEqual(validateAudit(null), ["not an object"]);
  assert.ok(validateAudit({}).length > 0);
  assert.ok(validateAudit({ version: 1, generatedAt: "x", score: 1, dimensions: {}, gate: { checks: [] }, issues: [{ id: "A1", severity: "nope", dimension: "x", title: "t" }] }).some((problem) => problem.includes("severity")));
  const good = { version: 1, generatedAt: "x", score: 1, dimensions: {}, gate: { checks: [] }, issues: [] };
  assert.deepEqual(validateAudit(good), []);
});

test("compareAudits marks direction of change", () => {
  const before = { score: 40, metrics: { axeViolations: 5, hardcodedColors: 20, uniqueFontFamilies: 4, p95FrameMs: 40, longTasks: 6 }, issues: [{}, {}] };
  const after = { score: 88, metrics: { axeViolations: 0, hardcodedColors: 2, uniqueFontFamilies: 2, p95FrameMs: 16, longTasks: 0 }, issues: [{}] };
  const rows = compareAudits(before, after);
  const score = rows.find((row) => row.key === "score");
  assert.equal(score?.improved, true);
  assert.equal(score?.delta, "+120%");
  const axe = rows.find((row) => row.key === "axe");
  assert.equal(axe?.after, 0);
  assert.equal(axe?.improved, true);
});

test("detectStack reads a static site correctly", () => {
  const dir = copyFixture("good");
  try {
    const stack = detectStack(dir);
    assert.equal(stack.framework.name, "Static HTML");
    assert.equal(stack.packageManager, "npm");
    assert.equal(stack.tokens.hasTokenFile, true);
    assert.ok(stack.tokens.rootVariables["--color-text"] === "#1a1a1a");
    assert.equal(stack.motion.respectsReducedMotion, true);
    assert.equal(stack.commands.devScript, "dev");
    assert.ok(stack.commands.serve?.includes("dev"));
    assert.ok(describeStack(stack).includes("Static HTML"));
  } finally {
    removeDir(dir);
  }
});

test("ensureProject is idempotent and keeps the first request", () => {
  const dir = copyFixture("good");
  try {
    const first = ensureProject({ cwd: dir, request: "first request" });
    assert.equal(first.request, "first request");
    const second = ensureProject({ cwd: dir, request: "second request" });
    assert.equal(second.createdAt, first.createdAt);
    assert.equal(second.request, "second request", "the request is updatable");
    assert.ok(readTokens(dir).version >= 1);
    assert.equal(readPlan(dir).plan.tasks.length, 0, "a fresh plan is an empty queue");
    const status = readStatus(dir);
    assert.equal(status.initialized, true);
    assert.equal(status.phase, "init");
  } finally {
    removeDir(dir);
  }
});
