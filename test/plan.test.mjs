import test from "node:test";
import assert from "node:assert/strict";
import {
  appendTaskNote,
  formatPlan,
  parsePlan,
  readyTasks,
  setTaskStatus,
  summarizePlan,
  taskBlock,
} from "../src/plan.mjs";

const SAMPLE = `# UI Plan

- Request: make it premium
- Created: 2026-01-01

## Tasks

- [ ] T1 — Establish design tokens
  - owner: design-system
  - depends: —
  - files: .ui/tokens.json, src/styles/**
  - done: tokens.json has color and space scales
  - gate: tokens
  - retries: 2

- [x] T2 — Migrate buttons
  - owner: implementer
  - depends: T1
  - files: src/components/Button.tsx
  - done: no hardcoded colors in Button.tsx
  - gate: tokens,typecheck

- [!] T3 — Add focus rings
  - owner: ux
  - depends: T2
  - done: axe reports zero violations on /
  - gate: a11y
  - notes: blocked by missing token

## Decisions

- Base-4 spacing scale
`;

test("parses tasks, fields and statuses", () => {
  const plan = parsePlan(SAMPLE);
  assert.equal(plan.tasks.length, 3);
  assert.deepEqual(plan.tasks[0].depends, []);
  assert.deepEqual(plan.tasks[0].files, [".ui/tokens.json", "src/styles/**"]);
  assert.equal(plan.tasks[0].retries, 2);
  assert.equal(plan.tasks[1].status, "done");
  assert.deepEqual(plan.tasks[1].depends, ["T1"]);
  assert.equal(plan.tasks[2].status, "failed");
  assert.deepEqual(plan.tasks[2].notes, ["blocked by missing token"]);
  assert.ok(plan.header.some((line) => line.includes("Request: make it premium")));
  assert.ok(plan.footer.some((line) => line.includes("## Decisions")));
});

test("round-trips through formatPlan without losing meaning", () => {
  const plan = parsePlan(SAMPLE);
  const text = formatPlan(plan);
  const again = parsePlan(text);
  assert.equal(again.tasks.length, 3);
  assert.deepEqual(
    again.tasks.map((task) => [task.id, task.status, task.owner, task.retries]),
    plan.tasks.map((task) => [task.id, task.status, task.owner, task.retries]),
  );
  assert.equal(formatPlan(again), text, "formatting must be stable");
});

test("setTaskStatus rewrites only the status character", () => {
  const { text, task } = setTaskStatus(SAMPLE, "T1", "done");
  assert.equal(task?.id, "T1");
  const plan = parsePlan(text);
  assert.equal(plan.tasks[0].status, "done");
  assert.equal(plan.tasks[2].status, "failed", "other tasks untouched");
  assert.match(text, /- \[x\] T1 — Establish design tokens/);
});

test("setTaskStatus on an unknown id is a no-op", () => {
  const { text, task } = setTaskStatus(SAMPLE, "T99", "done");
  assert.equal(task, null);
  assert.equal(text, SAMPLE);
});

test("appendTaskNote keeps the task parseable", () => {
  const text = appendTaskNote(SAMPLE, "T1", "attempt 1: gate failed on tokens");
  assert.equal(parsePlan(text).tasks.length, 3);
  assert.ok(text.includes("attempt 1: gate failed on tokens"));
});

test("readyTasks skips done tasks and keeps failed ones retryable", () => {
  // T1 is pending, T2 is done, T3 failed but its dependency (T2) is satisfied,
  // so T3 is offered again on the next run.
  const ready = readyTasks(parsePlan(SAMPLE));
  assert.deepEqual(ready.map((task) => task.id), ["T1", "T3"]);

  const blocked = parsePlan(SAMPLE.replace("- [x] T2", "- [ ] T2"));
  assert.deepEqual(readyTasks(blocked).map((task) => task.id), ["T1"]);
});

test("readyTasks returns tasks whose dependencies are done", () => {
  const plan = parsePlan(SAMPLE.replace("- [ ] T1", "- [x] T1"));
  assert.deepEqual(readyTasks(plan).map((task) => task.id), ["T3"]);
});

test("summarizePlan counts every status", () => {
  const summary = summarizePlan(parsePlan(SAMPLE));
  assert.deepEqual(summary, { total: 3, pending: 1, active: 0, done: 1, failed: 1 });
});

test("taskBlock is self-contained", () => {
  const block = taskBlock(parsePlan(SAMPLE).tasks[0]);
  assert.match(block, /### T1 — Establish design tokens/);
  assert.match(block, /Definition of done:/);
  assert.match(block, /Gate checks: tokens/);
});

test("tolerates missing fields and unknown keys", () => {
  const plan = parsePlan(
    ["## Tasks", "", "- [ ] T1 - Bare task", "  - weird: kept", ""].join("\n"),
  );
  assert.equal(plan.tasks.length, 1);
  assert.equal(plan.tasks[0].owner, "implementer");
  assert.equal(plan.tasks[0].retries, 3);
  assert.equal(plan.tasks[0].extra.weird, "kept");
  assert.ok(plan.tasks[0].done.length > 0, "a default definition of done is supplied");
});

test("clamps retries into a sane range", () => {
  const plan = parsePlan("## Tasks\n\n- [ ] T1 — X\n  - retries: 99\n\n- [ ] T2 — Y\n  - retries: 0\n");
  assert.equal(plan.tasks[0].retries, 10);
  assert.equal(plan.tasks[1].retries, 1);
});
