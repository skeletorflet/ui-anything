import test from "node:test";
import assert from "node:assert/strict";
import { checkTokens, isTokenSource } from "../src/gate/tokens.mjs";
import { checkMotion } from "../src/gate/motion.mjs";
import { extractErrors } from "../src/gate/scripts.mjs";
import { DEFAULT_GATE } from "../src/protocol.mjs";
import { formatGate, formatGateFeedback, scoreChecks } from "../src/gate/index.mjs";
import { copyFixture, removeDir, plain } from "./helpers.mjs";

test("token check fails on hardcoded colors and explains where", () => {
  const dir = copyFixture("app");
  try {
    const result = checkTokens({ cwd: dir, gate: DEFAULT_GATE, tokens: { color: {} } });
    assert.equal(result.status, "fail");
    const colors = result.findings.filter((finding) => finding.rule.startsWith("hardcoded-color"));
    assert.ok(colors.length >= 1, "fixture has at least one literal color");
    assert.ok(colors.every((finding) => typeof finding.file === "string" && typeof finding.line === "number"));
    assert.ok(result.details.filesScanned > 0);
  } finally {
    removeDir(dir);
  }
});

test("token sources are exempt from the literal-color rule", () => {
  assert.equal(isTokenSource("src/styles/tokens.css"), true);
  assert.equal(isTokenSource("tailwind.config.ts"), true);
  assert.equal(isTokenSource("src/theme.ts"), true);
  assert.equal(isTokenSource("src/components/Button.tsx"), false);
});

test("palette contrast failures are errors with the measured ratio", () => {
  const dir = copyFixture("app");
  try {
    const result = checkTokens({
      cwd: dir,
      gate: DEFAULT_GATE,
      tokens: { color: { "--color-text-muted": "#999999", "--color-bg": "#ffffff" } },
    });
    const contrastFinding = result.findings.find((finding) => finding.rule === "contrast");
    assert.ok(contrastFinding, "expected a contrast finding");
    assert.match(contrastFinding.message, /2\.\d+:1/);
    assert.equal(result.status, "fail");
  } finally {
    removeDir(dir);
  }
});

test("a clean project passes the token check", () => {
  const dir = copyFixture("good");
  try {
    const result = checkTokens({
      cwd: dir,
      gate: DEFAULT_GATE,
      tokens: {
        color: { "--color-text": "#1a1a1a", "--color-bg": "#ffffff", "--color-text-muted": "#565656", "--color-surface": "#f5f5f5" },
      },
    });
    assert.equal(result.status, "pass", JSON.stringify(result.findings.slice(0, 3)));
  } finally {
    removeDir(dir);
  }
});

test("motion check flags layout transitions, transition:all and missing reduced-motion", () => {
  const dir = copyFixture("app");
  try {
    const result = checkMotion({ cwd: dir, gate: DEFAULT_GATE, stack: { motion: {} } });
    assert.equal(result.status, "fail");
    const rules = new Set(result.findings.map((finding) => finding.rule));
    assert.ok(rules.has("non-composited-transition"), "width transition");
    assert.ok(rules.has("transition-all"), "transition: all");
    assert.ok(rules.has("missing-reduced-motion"), "no prefers-reduced-motion");
  } finally {
    removeDir(dir);
  }
});

test("motion check passes a transform-only, reduced-motion-aware file", () => {
  const dir = copyFixture("good");
  try {
    const result = checkMotion({ cwd: dir, gate: DEFAULT_GATE, stack: { motion: {} } });
    assert.equal(result.status, "pass", JSON.stringify(result.findings));
  } finally {
    removeDir(dir);
  }
});

test("extractErrors keeps the actionable lines and drops banners", () => {
  const output = [
    "> app@1.0.0 typecheck",
    "> tsc --noEmit",
    "",
    "src/Button.tsx(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
    "src/Card.tsx(3,1): error TS1005: ';' expected.",
    "",
    "Found 2 errors in 2 files.",
    "0 errors in node_modules",
  ].join("\n");
  const errors = extractErrors(output);
  assert.equal(errors.length, 2);
  assert.equal(errors[0].file, "src/Button.tsx");
  assert.equal(errors[0].line, 12);
});

test("scoreChecks weighs checks and ignores skips", () => {
  const passAll = scoreChecks([
    { id: "a11y", status: "pass" },
    { id: "tokens", status: "pass" },
  ]);
  assert.equal(passAll, 100);
  const half = scoreChecks([
    { id: "a11y", status: "fail" },
    { id: "tokens", status: "pass" },
  ]);
  assert.ok(half > 0 && half < 100);
  const skipped = scoreChecks([
    { id: "a11y", status: "fail" },
    { id: "lighthouse", status: "skip" },
  ]);
  assert.equal(skipped, 0);
});

const fakeGate = {
  passed: false,
  score: 55,
  failed: ["a11y", "tokens"],
  skipped: ["lint"],
  warned: [],
  ran: ["a11y", "tokens"],
  durationMs: 1200,
  meta: { profile: "standard" },
  checks: [
    {
      id: "a11y",
      label: "Accessibility (axe)",
      status: "fail",
      durationMs: 800,
      summary: "2 blocking axe violation(s)",
      findings: [
        { severity: "error", rule: "axe:image-alt", message: "critical · Images must have alternative text · img", file: "/", help: "Add alt" },
      ],
      details: { available: true },
    },
    {
      id: "tokens",
      label: "Design tokens",
      status: "fail",
      durationMs: 40,
      summary: "3 hardcoded colors",
      findings: [{ severity: "error", rule: "hardcoded-color", message: "Hardcoded color #ff0000", file: "src/a.css", line: 4 }],
      details: {},
    },
    { id: "lint", label: "Lint", status: "skip", durationMs: 0, summary: "no lint", findings: [], details: { hint: "add eslint" } },
  ],
};

test("formatGate prints stable PASS/FAIL/SKIP markers", () => {
  const text = plain(formatGate(fakeGate, { maxFindings: 5 }));
  assert.match(text, /FAIL a11y/);
  assert.match(text, /FAIL tokens/);
  assert.match(text, /SKIP lint/);
  assert.match(text, /src\/a\.css:4/);
  assert.match(text, /RESULT FAIL/);
  assert.match(text, /score 55\/100/);
});

test("formatGateFeedback is instruction-shaped, not prose", () => {
  const feedback = formatGateFeedback(fakeGate);
  assert.match(feedback, /Gate result: FAIL/);
  assert.match(feedback, /## FAIL a11y/);
  assert.match(feedback, /\[axe:image-alt\]/);
  assert.match(feedback, /fix: Add alt/);
});

test("formatGateFeedback says so when everything passed", () => {
  const text = formatGateFeedback({ score: 100, failed: [], checks: [] });
  assert.match(text, /Gate passed/);
});
