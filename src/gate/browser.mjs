/**
 * Browser checks: console noise, DOM/a11y structure, axe violations, frame
 * pacing. One Playwright session feeds four checks so the app is booted once.
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { PACKAGE_ROOT, uiPaths } from "../paths.mjs";
import { readText, run, writeJson, writeText, ensureDir } from "../util.mjs";

const SCRIPT_SOURCE = path.join(PACKAGE_ROOT, "src", "gate", "browser-audit.mjs");

/**
 * @param {string} name
 * @param {string[]} roots
 */
export function resolveModule(name, roots) {
  for (const root of roots) {
    try {
      const require = createRequire(path.join(root, "package.json"));
      return require.resolve(name);
    } catch {
      /* next root */
    }
  }
  return null;
}

/**
 * @param {{ cwd: string, gate: any, url: string | null, routes?: string[] }} options
 * @returns {Promise<{ ok: boolean, reason?: string, hint?: string, report?: any, durationMs: number }>}
 */
export async function runBrowserAudit({ cwd, gate, url, routes }) {
  const started = Date.now();
  const paths = uiPaths(cwd);
  const playwright = resolveModule("playwright", [cwd, PACKAGE_ROOT]) ?? resolveModule("playwright-core", [cwd, PACKAGE_ROOT]);
  if (!playwright) {
    return {
      ok: false,
      reason: "playwright is not installed",
      hint: "npm i -D playwright @axe-core/playwright axe-core && npx playwright install chromium",
      durationMs: Date.now() - started,
    };
  }
  if (!url) {
    return {
      ok: false,
      reason: "no URL to audit and no dev server command configured",
      hint: "Run `ui-anything init --url http://localhost:3000` or set gate.serve in .ui/project.json.",
      durationMs: Date.now() - started,
    };
  }

  ensureDir(paths.gateDir);
  const source = readText(SCRIPT_SOURCE);
  if (source == null) throw new Error(`Missing browser audit source: ${SCRIPT_SOURCE}`);
  const installed = readText(paths.gateBrowserScript);
  if (installed !== source) writeText(paths.gateBrowserScript, source);

  const configPath = path.join(paths.gateDir, "browser-config.json");
  const config = {
    cwd,
    url,
    out: paths.gateBrowser,
    routes: routes ?? gate.browser?.routes ?? ["/"],
    viewport: gate.browser?.viewport ?? { width: 1440, height: 900 },
    mobile: Boolean(gate.browser?.mobile),
    engine: gate.browser?.engine ?? "chromium",
    waitMs: gate.browser?.waitMs ?? 700,
    screenshots: Boolean(gate.browser?.screenshots),
    axe: gate.axe ?? {},
    fps: gate.fps ?? {},
    navigationTimeoutMs: Math.min(gate.serveTimeoutMs ?? 45_000, 60_000),
    resolveFrom: [PACKAGE_ROOT],
  };
  writeJson(configPath, config);

  // Always start from a clean artifact: a stale browser.json would let the gate
  // pass on yesterday's results.
  try {
    fs.rmSync(paths.gateBrowser, { force: true });
  } catch {
    /* ignore */
  }

  const result = await run(process.execPath, [paths.gateBrowserScript, configPath], {
    cwd,
    timeoutMs: Math.max(gate.timeoutMs ?? 900_000, 60_000),
  });

  const raw = readText(paths.gateBrowser);
  if (raw == null) {
    return {
      ok: false,
      reason: `browser audit produced no report (exit ${result.code})`,
      hint: (result.stderr || result.stdout || "no output").slice(-1200),
      durationMs: Date.now() - started,
    };
  }

  let report;
  try {
    report = JSON.parse(raw);
  } catch (error) {
    return {
      ok: false,
      reason: `browser report is not valid JSON: ${/** @type {Error} */ (error).message}`,
      durationMs: Date.now() - started,
    };
  }

  if (report.fatal) {
    return {
      ok: false,
      reason: `browser audit failed: ${report.fatal}`,
      hint: report.hint ?? report.stack?.join("\n"),
      report,
      durationMs: Date.now() - started,
    };
  }

  return { ok: true, report, durationMs: Date.now() - started };
}

/**
 * Turn the raw report into the four browser-backed check results.
 * @param {any} report
 * @param {any} gate
 */
export function mapBrowserChecks(report, gate, durationMs = 0) {
  /** @type {import("./tokens.mjs").Finding[]} */
  const findings = { console: [], dom: [], a11y: [], fps: [] };
  const routes = /** @type {any[]} */ (report?.routes ?? []).filter((route) => route && route.ok);
  const failedRoutes = /** @type {any[]} */ (report?.routes ?? []).filter((route) => !route || !route.ok);

  for (const route of failedRoutes) {
    const finding = {
      severity: /** @type {const} */ ("error"),
      rule: "navigation",
      message: `${route?.route ?? "?"} did not load: ${route?.error ?? "unknown error"}`,
      help: "The gate could not reach the page. Start the dev server or fix the URL in .ui/project.json.",
    };
    findings.console.push(finding);
    findings.dom.push(finding);
    findings.a11y.push(finding);
    findings.fps.push(finding);
  }

  /* console ---------------------------------------------------------------- */
  let consoleErrors = 0;
  for (const route of routes) {
    const messages = route.pageErrors.length
      ? route.pageErrors.map((error) => `pageerror: ${error.message}`)
      : [];
    for (const message of route.console.messages.filter((item) => item.type === "error")) {
      messages.push(message.text);
    }
    const unique = [...new Set(messages)];
    consoleErrors += unique.length;
    for (const message of unique.slice(0, 25)) {
      findings.console.push({
        severity: "error",
        rule: "console-error",
        message,
        file: route.route,
        help: "Errors thrown at runtime invalidate every visual claim the loop makes. Fix the source, not the log.",
      });
    }
  }
  const maxConsoleErrors = gate.console?.maxErrors ?? 0;

  /* dom -------------------------------------------------------------------- */
  let imagesWithoutAlt = 0;
  let unlabeledControls = 0;
  let duplicateIds = 0;
  let h1Issues = 0;
  let headingJumps = 0;
  let overflowRoutes = 0;
  let tinyTextCount = 0;

  for (const route of routes) {
    const dom = route.dom ?? {};
    imagesWithoutAlt += dom.images?.withoutAlt ?? 0;
    unlabeledControls += (dom.buttons?.unlabeled ?? 0) + (dom.links?.unlabeled ?? 0) + (dom.inputs?.unlabeled ?? 0);
    duplicateIds += (dom.duplicateIds ?? []).length;
    const h1Count = (dom.h1 ?? []).length;
    const maxH1 = gate.dom?.maxH1 ?? 1;
    if (h1Count > maxH1) {
      h1Issues += h1Count - maxH1;
      findings.dom.push({
        severity: "error",
        rule: "multiple-h1",
        message: `${route.route} has ${h1Count} <h1> elements (max ${maxH1})`,
        help: "One h1 per page; use h2+ for sections.",
      });
    }
    if (h1Count === 0) {
      findings.dom.push({
        severity: "warning",
        rule: "missing-h1",
        message: `${route.route} has no <h1>`,
      });
    }
    for (const jump of dom.headingOrder ?? []) {
      headingJumps += 1;
      findings.dom.push({
        severity: "warning",
        rule: "heading-order",
        message: `${route.route} jumps h${jump.from} → h${jump.to} ("${jump.text}")`,
      });
    }
    if ((dom.overflow?.horizontal ?? 0) > 1) {
      overflowRoutes += 1;
      findings.dom.push({
        severity: "error",
        rule: "horizontal-overflow",
        message: `${route.route} overflows horizontally by ${dom.overflow.horizontal}px`,
        help: "Find the widest element: flex/grid children without min-width:0, fixed widths, or long unbroken text.",
      });
    }
    tinyTextCount += (dom.tinyText ?? []).length;
    if ((dom.tinyText ?? []).length > 0) {
      findings.dom.push({
        severity: "warning",
        rule: "tiny-text",
        message: `${route.route} has ${(dom.tinyText ?? []).length} text node(s) under 12px`,
      });
    }
    if (gate.dom?.requireMain && !dom.hasMain) {
      findings.dom.push({ severity: "error", rule: "missing-main", message: `${route.route} has no <main> landmark` });
    }
    if (gate.dom?.requireLang && !dom.lang) {
      findings.dom.push({ severity: "error", rule: "missing-lang", message: `${route.route} has no lang attribute on <html>` });
    }
  }

  if (imagesWithoutAlt > (gate.dom?.maxImagesWithoutAlt ?? 0)) {
    findings.dom.push({
      severity: "error",
      rule: "img-alt",
      message: `${imagesWithoutAlt} image(s) without alt attribute`,
      help: "Decorative images get alt=\"\"; meaningful images get a description.",
    });
  }
  if (unlabeledControls > (gate.dom?.maxUnlabeledControls ?? 0)) {
    findings.dom.push({
      severity: "error",
      rule: "control-name",
      message: `${unlabeledControls} interactive control(s) without an accessible name`,
      help: "Icon buttons need aria-label; inputs need a <label for> or aria-label.",
    });
  }
  if (duplicateIds > (gate.dom?.maxDuplicateIds ?? 0)) {
    findings.dom.push({ severity: "error", rule: "duplicate-id", message: `${duplicateIds} duplicate id attribute(s)` });
  }

  /* a11y (axe) ------------------------------------------------------------- */
  const maxViolations = gate.axe?.maxViolations ?? 0;
  const blockingViolations = [];
  for (const route of routes) {
    const axe = route.axe ?? {};
    if (axe.available === false) continue;
    for (const violation of axe.blocking ?? []) {
      blockingViolations.push(violation);
      for (const node of violation.nodes.slice(0, 3)) {
        findings.a11y.push({
          severity: "error",
          rule: `axe:${violation.id}`,
          message: `${violation.impact ?? "?"} · ${violation.help} · ${node.target}`,
          file: route.route,
          snippet: node.html,
          help: node.summary || violation.helpUrl,
        });
      }
      if (violation.nodeCount > 3) {
        findings.a11y.push({
          severity: "error",
          rule: `axe:${violation.id}`,
          message: `…and ${violation.nodeCount - 3} more node(s) for ${violation.id}`,
        });
      }
    }
  }
  const axeAvailable = routes.some((route) => route.axe?.available);
  if (!axeAvailable) {
    const reason = routes.find((route) => route.axe)?.axe?.reason ?? "axe-core could not be injected";
    findings.a11y.push({
      severity: "error",
      rule: "axe-unavailable",
      message: `accessibility was not measured: ${reason}`,
      help: "npm i -D axe-core. A skipped a11y check is never a pass.",
    });
  }

  /* fps -------------------------------------------------------------------- */
  const fpsSamples = routes.map((route) => route.fps).filter((fps) => fps && !fps.error);
  const worstP95 = fpsSamples.reduce((max, fps) => Math.max(max, fps.p95FrameMs ?? 0), 0);
  const totalLongTasks = fpsSamples.reduce((sum, fps) => sum + (fps.longTasks ?? 0), 0);
  const maxLongTask = fpsSamples.reduce((max, fps) => Math.max(max, fps.maxLongTaskMs ?? 0), 0);

  if (fpsSamples.length > 0) {
    if (worstP95 > (gate.fps?.p95FrameMs ?? 26)) {
      findings.fps.push({
        severity: "error",
        rule: "frame-pacing",
        message: `p95 frame time ${worstP95}ms during scroll (limit ${gate.fps?.p95FrameMs}ms)`,
        help: "Look for layout-triggering animation, large images without dimensions, or scroll listeners writing styles every frame.",
      });
    }
    if (totalLongTasks > (gate.fps?.maxLongTasks ?? 2)) {
      findings.fps.push({
        severity: "error",
        rule: "long-tasks",
        message: `${totalLongTasks} long task(s) during scroll, worst ${maxLongTask}ms`,
        help: "Split the work: defer non-critical JS, memoize list rendering, virtualize long lists.",
      });
    }
  }

  const reducedMotion = routes.find((route) => route.reducedMotion)?.reducedMotion ?? null;

  const make = (/** @type {"console" | "dom" | "a11y" | "fps"} */ id, label, failed, summary, details = {}) => ({
    id,
    label,
    status: /** @type {"pass" | "fail" | "warn"} */ (failed ? "fail" : findings[id].some((finding) => finding.severity === "warning") ? "warn" : "pass"),
    durationMs: Math.round(durationMs / 4),
    summary,
    findings: findings[id],
    details,
  });

  const domFailed =
    imagesWithoutAlt > (gate.dom?.maxImagesWithoutAlt ?? 0) ||
    unlabeledControls > (gate.dom?.maxUnlabeledControls ?? 0) ||
    duplicateIds > (gate.dom?.maxDuplicateIds ?? 0) ||
    h1Issues > 0 ||
    overflowRoutes > 0 ||
    failedRoutes.length > 0;

  return [
    make("console", "Console", consoleErrors > maxConsoleErrors, `${consoleErrors} runtime error(s) across ${routes.length || 0} route(s)`, {
      errors: consoleErrors,
      routes: routes.map((route) => route.route),
      messages: routes.flatMap((route) => route.console.messages).slice(0, 30),
    }),
    make(
      "dom",
      "DOM & structure",
      domFailed,
      `${imagesWithoutAlt} img w/o alt · ${unlabeledControls} unlabeled controls · ${duplicateIds} duplicate ids · ${overflowRoutes} overflow route(s)`,
      {
        imagesWithoutAlt,
        unlabeledControls,
        duplicateIds,
        h1Issues,
        headingJumps,
        overflowRoutes,
        tinyTextCount,
        styles: routes.map((route) => ({ route: route.route, styles: route.styles })).slice(0, 3),
        metrics: routes.map((route) => ({ route: route.route, metrics: route.metrics, dom: route.dom })).slice(0, 3),
      },
    ),
    make(
      "a11y",
      "Accessibility (axe)",
      !axeAvailable || blockingViolations.length > maxViolations,
      axeAvailable ? `${blockingViolations.length} blocking axe violation(s)` : "axe-core unavailable",
      {
        available: axeAvailable,
        violations: blockingViolations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          help: violation.help,
          nodes: violation.nodeCount,
          url: violation.helpUrl,
        })),
        incomplete: routes.flatMap((route) => route.axe?.incomplete ?? []).slice(0, 10),
        tagCount: routes.reduce((sum, route) => sum + (route.axe?.passes ?? 0), 0),
      },
    ),
    make(
      "fps",
      "Frame pacing",
      worstP95 > (gate.fps?.p95FrameMs ?? 26) || totalLongTasks > (gate.fps?.maxLongTasks ?? 2),
      `${fpsSamples.length} sample(s) · p95 ${worstP95}ms · ${totalLongTasks} long task(s) · worst ${maxLongTask}ms`,
      {
        samples: fpsSamples,
        reducedMotion,
        animationsRunning: routes.map((route) => route.metrics?.runningAnimations ?? null),
      },
    ),
  ];
}

/**
 * Skip result for every browser-backed check when the browser cannot run.
 * @param {string} reason
 * @param {string} [hint]
 */
export function browserSkipChecks(reason, hint) {
  const ids = [
    ["console", "Console"],
    ["dom", "DOM & structure"],
    ["a11y", "Accessibility (axe)"],
    ["fps", "Frame pacing"],
  ];
  return ids.map(([id, label]) => ({
    id,
    label,
    status: /** @type {const} */ ("skip"),
    durationMs: 0,
    summary: reason,
    findings: [],
    details: { reason, hint },
  }));
}
