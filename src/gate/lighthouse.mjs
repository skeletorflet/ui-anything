/**
 * Optional Lighthouse check.
 *
 * Opt-in, because Lighthouse is a 60-second, flaky-in-CI measurement. When it
 * is enabled the numbers are still parsed to text: category scores, plus the
 * three biggest opportunities with their estimated savings.
 */

import path from "node:path";
import { localBin, readJson, run, tail, which } from "../util.mjs";

/**
 * @param {{ cwd: string, url: string, gate: any, outFile: string, log?: (line: string) => void }} options
 */
export async function checkLighthouse({ cwd, url, gate, outFile, log = () => {} }) {
  const started = Date.now();
  const config = gate.lighthouse ?? {};
  const binary = localBin("lighthouse", cwd) ?? (await which("lighthouse"));

  if (!binary) {
    return {
      id: "lighthouse",
      label: "Lighthouse",
      status: /** @type {const} */ ("skip"),
      durationMs: Date.now() - started,
      summary: "lighthouse not installed",
      findings: [],
      details: { reason: "no lighthouse binary", hint: "npm i -D lighthouse (or `npm i -g lighthouse`)" },
    };
  }

  log(`lighthouse → ${url}`);
  const result = await run(
    binary,
    [
      url,
      "--output=json",
      `--output-path=${outFile}`,
      "--only-categories=performance,accessibility,best-practices,seo",
      "--chrome-flags=--headless=new --no-sandbox --disable-gpu",
      "--quiet",
    ],
    { cwd, timeoutMs: 240_000 },
  );

  const report = readJson(outFile, null);
  if (!report?.categories) {
    return {
      id: "lighthouse",
      label: "Lighthouse",
      status: /** @type {const} */ ("fail"),
      durationMs: Date.now() - started,
      summary: `lighthouse produced no report (exit ${result.code})`,
      findings: [{ severity: "error", rule: "lighthouse", message: tail(result.stderr || result.stdout, 800) }],
      details: { command: binary, exitCode: result.code },
    };
  }

  const scores = {};
  for (const [key, category] of Object.entries(report.categories)) {
    scores[key] = typeof /** @type {any} */ (category).score === "number" ? /** @type {any} */ (category).score : null;
  }

  const limits = {
    performance: config.minPerformance ?? 0.85,
    accessibility: config.minAccessibility ?? 0.95,
    "best-practices": config.minBestPractices ?? 0.9,
    seo: config.minSeo ?? 0.9,
  };

  /** @type {import("./tokens.mjs").Finding[]} */
  const findings = [];
  for (const [category, minimum] of Object.entries(limits)) {
    const score = scores[category];
    if (score == null || minimum == null) continue;
    if (score + 1e-6 < minimum) {
      findings.push({
        severity: "error",
        rule: `lighthouse:${category}`,
        message: `${category} ${Math.round(score * 100)} < required ${Math.round(minimum * 100)}`,
      });
    }
  }

  const opportunities = Object.values(report.audits ?? {})
    .filter((audit) => /** @type {any} */ (audit).details?.type === "opportunity" && /** @type {any} */ (audit).score !== 1)
    .map((audit) => ({
      id: /** @type {any} */ (audit).id,
      title: /** @type {any} */ (audit).title,
      displayValue: /** @type {any} */ (audit).displayValue,
      savingsMs: /** @type {any} */ (audit).details?.overallSavingsMs ?? 0,
      savingsBytes: /** @type {any} */ (audit).details?.overallSavingsBytes ?? 0,
    }))
    .sort((a, b) => b.savingsMs - a.savingsMs)
    .slice(0, 5);

  return {
    id: "lighthouse",
    label: "Lighthouse",
    status: findings.some((finding) => finding.severity === "error") ? /** @type {const} */ ("fail") : "pass",
    durationMs: Date.now() - started,
    summary: Object.entries(scores)
      .map(([category, score]) => `${category.slice(0, 4)} ${score == null ? "—" : Math.round(score * 100)}`)
      .join(" · "),
    findings,
    details: { scores, limits, opportunities, report: path.relative(cwd, outFile) },
  };
}
