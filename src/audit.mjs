/**
 * Deterministic audit.
 *
 * The Auditor agent is allowed to add judgement (priorities, grouping, fixes),
 * but the numbers and the issue list come from the gate. If the model writes a
 * broken JSON file, this module regenerates the truth and the run continues.
 */

import { delta } from "./util.mjs";

const DIMENSION_BY_CHECK = {
  a11y: "accessibility",
  dom: "accessibility",
  tokens: "tokens",
  motion: "motion",
  fps: "performance",
  lighthouse: "performance",
  console: "correctness",
  typecheck: "correctness",
  lint: "correctness",
  build: "correctness",
};

const DIMENSIONS = ["accessibility", "tokens", "motion", "performance", "states", "correctness", "consistency"];

/**
 * @param {{ gate: any, tokens?: any, stack?: any }} options
 */
export function buildAudit({ gate, tokens, stack }) {
  /** @type {Array<any>} */
  const issues = [];
  let index = 1;

  for (const check of gate.checks ?? []) {
    const dimension = DIMENSION_BY_CHECK[check.id] ?? "consistency";
    /** @type {any[]} */
    const findings = (check.findings ?? []).filter(
      (finding) => finding.severity === "error" || finding.severity === "warning" || check.status === "fail",
    );
    for (const finding of findings) {
      issues.push({
        id: `G${index++}`,
        severity:
          finding.severity === "error"
            ? check.id === "a11y" || check.id === "console"
              ? "critical"
              : "high"
            : "medium",
        dimension,
        title: finding.message.length > 120 ? `${finding.message.slice(0, 117)}…` : finding.message,
        evidence: [finding.file, finding.line].filter(Boolean).join(":") || check.summary,
        impact: finding.help ?? `Fails the \`${check.id}\` check.`,
        fix: finding.help ?? "Fix the finding, then re-run the gate.",
        gate: check.id,
        rule: finding.rule,
      });
    }
    if (check.status === "fail" && findings.length === 0) {
      issues.push({
        id: `G${index++}`,
        severity: "high",
        dimension,
        title: `${check.id} failed: ${check.summary}`,
        evidence: check.summary,
        impact: `The \`${check.id}\` check cannot pass.`,
        fix: check.details?.hint ?? "Read the gate output and fix the first error.",
        gate: check.id,
      });
    }
  }

  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  issues.sort((a, b) => order[a.severity] - order[b.severity]);
  // Renumber after sorting so `A1` always means "the worst issue right now".
  issues.forEach((issue, position) => {
    issue.id = `G${position + 1}`;
  });

  const metrics = collectMetrics(gate);

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    summary: summarize(gate, metrics),
    score: gate.score ?? 0,
    dimensions: Object.fromEntries(
      DIMENSIONS.map((dimension) => [
        dimension,
        {
          score: dimensionScore(gate, dimension),
          issues: issues.filter((issue) => issue.dimension === dimension).length,
        },
      ]),
    ),
    gate: {
      passed: gate.passed,
      score: gate.score,
      failed: gate.failed,
      skipped: gate.skipped,
      warned: gate.warned,
      checks: (gate.checks ?? []).map((check) => ({
        id: check.id,
        status: check.status,
        summary: check.summary,
        durationMs: check.durationMs,
      })),
    },
    metrics,
    tokens: tokens
      ? {
          colors: Object.keys(tokens.color ?? {}).length,
          space: Object.keys(tokens.space ?? {}).length,
          radius: Object.keys(tokens.radius ?? {}).length,
          files: tokens.source ?? [],
        }
      : null,
    stack: stack
      ? {
          framework: stack.framework?.name,
          styling: stack.styling?.tailwind ? "tailwind" : stack.styling?.styledComponents ? "styled-components" : "css",
          motion: stack.motion?.framerMotion ? "framer-motion" : stack.motion?.gsap ? "gsap" : "css",
        }
      : null,
    issues,
  };
}

/**
 * @param {any} gate
 */
function collectMetrics(gate) {
  const dom = gate.checks?.find((/** @type {any} */ check) => check.id === "dom");
  const a11y = gate.checks?.find((/** @type {any} */ check) => check.id === "a11y");
  const fps = gate.checks?.find((/** @type {any} */ check) => check.id === "fps");
  const tokens = gate.checks?.find((/** @type {any} */ check) => check.id === "tokens");
  const firstMetrics = dom?.details?.metrics?.[0]?.metrics ?? null;

  return {
    axeViolations: a11y?.details?.violations?.length ?? 0,
    axeAvailable: Boolean(a11y?.details?.available),
    hardcodedColors: tokens?.details?.hardcoded ?? null,
    uniqueTextColors: firstMetrics?.uniqueTextColors ?? null,
    uniqueBackgrounds: firstMetrics?.uniqueBackgrounds ?? null,
    uniqueFontFamilies: firstMetrics?.uniqueFontFamilies ?? null,
    uniqueFontSizes: firstMetrics?.uniqueFontSizes ?? null,
    uniqueRadii: firstMetrics?.uniqueRadii ?? null,
    uniqueShadows: firstMetrics?.uniqueShadows ?? null,
    p95FrameMs: fps?.details?.samples?.[0]?.p95FrameMs ?? null,
    longTasks: fps?.details?.samples?.reduce((/** @type {number} */ sum, /** @type {any} */ sample) => sum + (sample.longTasks ?? 0), 0) ?? null,
    reducedMotionAnimations: fps?.details?.reducedMotion?.animationsRunning ?? null,
  };
}

/**
 * @param {any} gate
 * @param {string} dimension
 */
function dimensionScore(gate, dimension) {
  const checks = (gate.checks ?? []).filter((/** @type {any} */ check) => DIMENSION_BY_CHECK[check.id] === dimension && check.status !== "skip");
  if (checks.length === 0) return null;
  const earned = checks.reduce(
    (/** @type {number} */ sum, /** @type {any} */ check) => sum + (check.status === "pass" ? 1 : check.status === "warn" ? 0.6 : 0),
    0,
  );
  return Math.round((earned / checks.length) * 100);
}

/**
 * @param {any} gate
 * @param {any} metrics
 */
function summarize(gate, metrics) {
  const failed = gate.failed ?? [];
  const parts = [];
  if (failed.length === 0) parts.push("Gate passes on every enabled check.");
  else parts.push(`Failing: ${failed.join(", ")}.`);
  if (metrics.axeViolations) parts.push(`${metrics.axeViolations} blocking axe violation(s).`);
  if (metrics.hardcodedColors) parts.push(`${metrics.hardcodedColors} hardcoded color(s).`);
  if (metrics.uniqueFontFamilies && metrics.uniqueFontFamilies > 2) parts.push(`${metrics.uniqueFontFamilies} font families in use.`);
  if ((gate.skipped ?? []).length) parts.push(`Skipped (not measured): ${gate.skipped.join(", ")}.`);
  return parts.join(" ");
}

/**
 * Validate a model-written audit before accepting it: the schema is small and a
 * corrupted file would poison the plan.
 * @param {any} audit
 */
export function validateAudit(audit) {
  const problems = [];
  if (!audit || typeof audit !== "object") return ["not an object"];
  for (const key of ["version", "generatedAt", "score", "dimensions", "gate", "issues"]) {
    if (!(key in audit)) problems.push(`missing ${key}`);
  }
  if (!Array.isArray(audit.issues)) problems.push("issues is not an array");
  else {
    audit.issues.forEach((/** @type {any} */ issue, /** @type {number} */ index) => {
      if (!issue || typeof issue !== "object") {
        problems.push(`issues[${index}] is not an object`);
        return;
      }
      for (const key of ["id", "severity", "dimension", "title"]) {
        if (typeof issue[key] !== "string" || issue[key].trim() === "") problems.push(`issues[${index}].${key} missing`);
      }
      if (issue.severity && !["critical", "high", "medium", "low"].includes(issue.severity)) {
        problems.push(`issues[${index}].severity invalid: ${issue.severity}`);
      }
    });
  }
  if (audit.gate && !Array.isArray(audit.gate.checks)) problems.push("gate.checks is not an array");
  return problems;
}

/**
 * Before/after table used by `.ui/report.md` and `ui-anything status`.
 * @param {any} baseline
 * @param {any} final
 */
export function compareAudits(baseline, final) {
  if (!baseline || !final) return [];
  const rows = [
    { key: "score", label: "Gate score", before: baseline.score, after: final.score, better: "up" },
    { key: "axe", label: "axe violations", before: baseline.metrics?.axeViolations, after: final.metrics?.axeViolations, better: "down" },
    { key: "colors", label: "hardcoded colors", before: baseline.metrics?.hardcodedColors, after: final.metrics?.hardcodedColors, better: "down" },
    { key: "fonts", label: "font families", before: baseline.metrics?.uniqueFontFamilies, after: final.metrics?.uniqueFontFamilies, better: "down" },
    { key: "sizes", label: "font sizes", before: baseline.metrics?.uniqueFontSizes, after: final.metrics?.uniqueFontSizes, better: "down" },
    { key: "radii", label: "radii", before: baseline.metrics?.uniqueRadii, after: final.metrics?.uniqueRadii, better: "down" },
    { key: "shadows", label: "shadows", before: baseline.metrics?.uniqueShadows, after: final.metrics?.uniqueShadows, better: "down" },
    { key: "p95", label: "p95 frame (ms)", before: baseline.metrics?.p95FrameMs, after: final.metrics?.p95FrameMs, better: "down" },
    { key: "longtasks", label: "long tasks", before: baseline.metrics?.longTasks, after: final.metrics?.longTasks, better: "down" },
    { key: "issues", label: "open issues", before: baseline.issues?.length, after: final.issues?.length, better: "down" },
  ];
  return rows.map((row) => ({
    ...row,
    delta: typeof row.before === "number" && typeof row.after === "number" ? delta(row.before, row.after) : "—",
    improved:
      typeof row.before === "number" && typeof row.after === "number"
        ? row.better === "up"
          ? row.after > row.before
          : row.after < row.before
        : null,
  }));
}
