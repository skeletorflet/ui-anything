/**
 * Human-facing run report. Markdown, no screenshots, no adjectives: the same
 * numbers the gate produced, before and after.
 */

import path from "node:path";
import { compareAudits } from "./audit.mjs";
import { formatGate } from "./gate/index.mjs";
import { summarizePlan } from "./plan.mjs";
import { humanMs, writeText } from "./util.mjs";
import { uiPaths } from "./paths.mjs";

/**
 * @param {{ cwd: string, project: any, baseline: any, final: any, gate: any, plan: any, runs: any[], startedAt: number }} options
 */
export function writeReport({ cwd, project, baseline, final, gate, plan, runs, startedAt }) {
  const rows = compareAudits(baseline, final);
  const summary = summarizePlan(plan);
  const lines = [];

  lines.push("# UI Upgrade Report");
  lines.push("");
  lines.push(`- Request: ${project.request || "(none)"}`);
  lines.push(`- Generated: ${new Date().toISOString()}`);
  lines.push(`- Duration: ${humanMs(Date.now() - startedAt)}`);
  lines.push(`- Agent runner: \`${project.harness}\``);
  lines.push(`- Stack: ${project.stack?.framework?.name ?? "unknown"} · ${project.stack?.packageManager ?? "npm"}`);
  lines.push("");
  lines.push(`## Result: ${final?.score ?? 0}/100 ${gate?.passed ? "· gate PASS" : "· gate FAIL"}`);
  lines.push("");
  lines.push("| Metric | Before | After | Δ |");
  lines.push("| --- | ---: | ---: | ---: |");
  for (const row of rows) {
    const mark = row.improved === true ? "✅" : row.improved === false ? "⚠️" : "";
    lines.push(`| ${row.label} | ${row.before ?? "—"} | ${row.after ?? "—"} | ${row.delta} ${mark} |`);
  }
  lines.push("");
  lines.push("## Tasks");
  lines.push("");
  lines.push("| Task | Status | Owner | Title | Attempts |");
  lines.push("| --- | --- | --- | --- | ---: |");
  for (const task of plan.tasks) {
    const attempts = runs.filter((run) => run.task === task.id).length;
    lines.push(`| ${task.id} | ${task.status} | ${task.owner} | ${task.title} | ${attempts} |`);
  }
  lines.push("");
  lines.push(`Queue: ${summary.total} tasks · ${summary.done} done · ${summary.failed} failed · ${summary.pending} pending.`);
  lines.push("");

  if (gate) {
    lines.push("## Gate (final)");
    lines.push("");
    lines.push("```text");
    lines.push(formatGate(gate, { maxFindings: 6 }));
    lines.push("```");
    lines.push("");
  }

  if (baseline?.issues?.length) {
    const finalIds = new Set((final?.issues ?? []).map((/** @type {any} */ issue) => issue.title));
    const resolved = baseline.issues.filter((/** @type {any} */ issue) => !finalIds.has(issue.title));
    if (resolved.length) {
      lines.push(`## Resolved (${resolved.length})`);
      lines.push("");
      for (const issue of resolved.slice(0, 40)) lines.push(`- ${issue.title}${issue.evidence ? ` — ${issue.evidence}` : ""}`);
      lines.push("");
    }
  }

  const remaining = (final?.issues ?? []).slice(0, 25);
  if (remaining.length) {
    lines.push(`## Remaining (${final.issues.length})`);
    lines.push("");
    for (const issue of remaining) {
      lines.push(`- **${issue.severity}** ${issue.title}${issue.evidence ? ` — \`${issue.evidence}\`` : ""}`);
      if (issue.fix) lines.push(`  - fix: ${issue.fix}`);
    }
    lines.push("");
  }

  lines.push("## Files");
  lines.push("");
  for (const run of runs.slice(-30)) {
    lines.push(`- ${run.task ? `${run.task} · ` : ""}${run.role} → ${run.ok ? "ok" : "failed"} (${humanMs(run.durationMs)})`);
  }
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("Regenerate the numbers at any time:");
  lines.push("");
  lines.push("```bash");
  lines.push("ui-anything gate");
  lines.push("ui-anything status");
  lines.push("```");
  lines.push("");

  const out = uiPaths(cwd).report;
  writeText(out, lines.join("\n"));
  return { file: path.relative(cwd, out), text: lines.join("\n") };
}
