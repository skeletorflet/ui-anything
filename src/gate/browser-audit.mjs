/**
 * browser-audit.mjs — a standalone Playwright probe, generated into `.ui/gate/`.
 *
 * Design constraints, in order:
 *   1. Never throw away partial results: one broken section must not hide the
 *      others. Each section is wrapped.
 *   2. Everything is text or numbers. No human ever has to look at a screenshot
 *      for the loop to converge.
 *   3. It runs from `node`, resolving `playwright` and `axe-core` from the
 *      target project first, then from ui-anything's own dependencies.
 *
 * Usage:  node .ui/gate/browser-audit.mjs <config.json>
 * Config: { cwd, url, out, routes, viewport, mobile, engine, waitMs, axe, fps, screenshots }
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const configPath = process.argv[2];
if (!configPath) {
  process.stderr.write("usage: node browser-audit.mjs <config.json>\n");
  process.exit(64);
}

const config = JSON.parse(fs.readFileSync(configPath, "utf8"));

/** Directories searched for playwright/axe-core, after the target project. */
const RESOLVE_ROOTS = [config.cwd ?? process.cwd(), ...(config.resolveFrom ?? [])].filter(Boolean);

const started = Date.now();

/** @type {any} */
const report = {
  generatedAt: new Date().toISOString(),
  url: config.url,
  engine: config.engine ?? "chromium",
  routes: [],
  fatal: null,
  playwright: { resolved: null, version: null },
  axe: { available: false },
  durationMs: 0,
};

main().catch((error) => {
  report.fatal = `${error?.name ?? "Error"}: ${error?.message ?? error}`;
  report.stack = String(error?.stack ?? "").split("\n").slice(0, 8);
  finish(2);
});

async function main() {
  const playwrightEntry = resolveModule("playwright", RESOLVE_ROOTS) ?? resolveModule("playwright-core", RESOLVE_ROOTS);
  if (!playwrightEntry) {
    report.fatal = "playwright-not-installed";
    report.hint = "npm i -D playwright && npx playwright install chromium (or: ui-anything doctor)";
    finish(2);
    return;
  }

  const module = await import(pathToFileURL(playwrightEntry).href);
  const pw = module.chromium ? module : module.default;
  report.playwright.resolved = playwrightEntry;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(playwrightEntry), "..", "package.json"), "utf8"));
    report.playwright.version = pkg.version ?? null;
  } catch {
    /* optional */
  }

  const engineName = config.engine ?? "chromium";
  const engine = pw[engineName] ?? pw.chromium;
  const browser = await launch(engine);

  try {
    for (const route of config.routes ?? ["/"]) {
      report.routes.push(await auditRoute(browser, route));
    }
  } finally {
    await browser.close().catch(() => {});
  }

  finish(0);
}

/**
 * Headless Chromium can be missing its bundled build; fall back to system Chrome/Edge.
 * @param {any} engine
 */
async function launch(engine) {
  const attempts = [
    { headless: true },
    { headless: true, channel: "chrome" },
    { headless: true, channel: "msedge" },
  ];
  let lastError;
  for (const options of attempts) {
    try {
      return await engine.launch(options);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * @param {any} browser
 * @param {string} route
 */
async function auditRoute(browser, route) {
  const url = new URL(route, config.url).toString();
  const viewport = config.mobile ? { width: 390, height: 844 } : (config.viewport ?? { width: 1440, height: 900 });
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    isMobile: Boolean(config.mobile),
    hasTouch: Boolean(config.mobile),
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  /** @type {Array<{ type: string, text: string }>} */
  const consoleMessages = [];
  /** @type {Array<{ message: string, stack?: string }>} */
  const pageErrors = [];
  /** @type {Array<{ url: string, status: number }>} */
  const failedRequests = [];

  page.on("console", (message) => {
    const type = message.type();
    if (type !== "error" && type !== "warning") return;
    const text = message.text().slice(0, 600);
    // A missing favicon is a browser default request, not an application error.
    const location = typeof message.location === "function" ? message.location() : null;
    const source = location?.url ?? "";
    if (/favicon\.ico/i.test(`${text} ${source}`)) return;
    if (/^Failed to load resource/i.test(text) && source === "") return;
    consoleMessages.push({ type, text: source ? `${text} (${source})` : text });
  });
  page.on("pageerror", (error) => {
    pageErrors.push({ message: String(error.message).slice(0, 600), stack: String(error.stack ?? "").split("\n").slice(0, 4).join("\n") });
  });
  page.on("requestfailed", (request) => {
    const url = request.url().slice(0, 200);
    if (/favicon\.ico/i.test(url)) return;
    failedRequests.push({ url, status: 0 });
  });

  const result = {
    route,
    url,
    ok: false,
    status: null,
    loadMs: null,
    console: { messages: consoleMessages, errors: 0, warnings: 0 },
    pageErrors,
    failedRequests: [],
    dom: null,
    styles: null,
    metrics: null,
    axe: null,
    fps: null,
    reducedMotion: null,
    screenshots: [],
    error: null,
  };

  try {
    const navigationStart = Date.now();
    const response = await page.goto(url, { waitUntil: "load", timeout: config.navigationTimeoutMs ?? 45_000 });
    result.status = response?.status() ?? null;
    result.loadMs = Date.now() - navigationStart;
    await page.waitForTimeout(config.waitMs ?? 700);
    result.ok = true;
  } catch (error) {
    result.error = `navigation failed: ${error.message}`;
    return finishRoute(context, page, result);
  }

  result.dom = await section("dom", () => page.evaluate(collectDom));
  result.styles = await section("styles", () => page.evaluate(collectStyles, SELECTORS));
  result.metrics = await section("metrics", () => page.evaluate(collectMetrics));
  result.fps = await section("fps", () => measureFps(page, config.fps ?? {}));
  result.axe = await section("axe", () => runAxe(page, config.axe ?? {}));
  result.reducedMotion = await section("reducedMotion", () => measureReducedMotion(browser, url, config));

  if (config.screenshots) {
    const dir = path.join(path.dirname(config.out), "screenshots");
    fs.mkdirSync(dir, { recursive: true });
    const name = `${viewport.width}x${viewport.height}-${route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "root"}`;
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file, fullPage: true }).catch(() => {});
    result.screenshots.push(path.relative(process.cwd(), file));
  }

  result.console.errors = consoleMessages.filter((message) => message.type === "error").length;
  result.console.warnings = consoleMessages.filter((message) => message.type === "warning").length;
  result.console.messages = consoleMessages.slice(0, 40);
  result.failedRequests = failedRequests.slice(0, 20);

  return finishRoute(context, page, result);
}

/**
 * @param {any} context
 * @param {any} page
 * @param {any} result
 */
async function finishRoute(context, page, result) {
  await page.close().catch(() => {});
  await context.close().catch(() => {});
  return result;
}

/** The selectors whose computed styles the gate reports. */
const SELECTORS = [
  "body",
  "h1",
  "h2",
  "h3",
  "p",
  "a",
  "button",
  "nav",
  "header",
  "main",
  "footer",
  "input",
  "select",
  "textarea",
  "[role=button]",
  "[class*='btn']",
  "[class*='button']",
  "[class*='card']",
  "[class*='hero']",
  "[class*='nav']",
];

/* -------------------------------------------------------------------------- */
/* In-page collectors (serialized into the page: no closures allowed)         */
/* -------------------------------------------------------------------------- */

function collectDom() {
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  };
  const accessibleName = (element) => {
    const aria = element.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim();
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim();
      if (text) return text;
    }
    const text = (element.innerText ?? element.textContent ?? "").trim();
    if (text) return text;
    const img = element.querySelector("img[alt]");
    if (img) return (img.getAttribute("alt") ?? "").trim();
    const title = element.getAttribute("title");
    return title ? title.trim() : "";
  };

  const images = [...document.querySelectorAll("img")].filter(visible);
  const buttons = [...document.querySelectorAll("button, [role=button]")].filter(visible);
  const links = [...document.querySelectorAll("a[href]")].filter(visible);
  const inputs = [...document.querySelectorAll("input, select, textarea")].filter(visible);
  const interactive = [...document.querySelectorAll("a[href], button, input, select, textarea, [role=button], [tabindex]")].filter(visible);

  const ids = new Map();
  for (const element of document.querySelectorAll("[id]")) {
    ids.set(element.id, (ids.get(element.id) ?? 0) + 1);
  }
  const duplicateIds = [...ids.entries()].filter(([, count]) => count > 1).map(([id, count]) => ({ id, count }));

  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(visible).map((heading) => ({
    level: Number(heading.tagName.slice(1)),
    text: (heading.innerText ?? "").trim().slice(0, 80),
  }));
  const headingOrder = [];
  let previous = 0;
  for (const heading of headings) {
    if (previous && heading.level > previous + 1) headingOrder.push({ from: previous, to: heading.level, text: heading.text });
    previous = heading.level;
  }

  const unlabeledInputs = inputs
    .filter((input) => {
      const type = (input.getAttribute("type") ?? "").toLowerCase();
      if (["hidden", "submit", "button", "reset"].includes(type)) return false;
      if (input.getAttribute("aria-label") || input.getAttribute("aria-labelledby") || input.getAttribute("title")) return false;
      if (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`)) return false;
      if (input.closest("label")) return false;
      return true;
    })
    .map((input) => input.outerHTML.slice(0, 120));

  const genericLinkText = /^(click here|here|read more|more|link|this)$/i;
  const genericLinks = links.filter((link) => genericLinkText.test(accessibleName(link))).map((link) => accessibleName(link));

  const textNodes = [...document.querySelectorAll("p, li, span, td, th, label, a, button, h1, h2, h3, h4, small, strong, em")]
    .filter((element) => visible(element) && (element.innerText ?? "").trim().length > 1)
    .slice(0, 400);

  const tinyText = [];
  for (const element of textNodes) {
    const style = getComputedStyle(element);
    const size = Number.parseFloat(style.fontSize);
    if (size > 0 && size < 12) {
      tinyText.push({ text: (element.innerText ?? "").trim().slice(0, 50), fontSize: size, tag: element.tagName.toLowerCase() });
    }
  }

  const overflow = {
    horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    vertical: document.documentElement.scrollHeight - document.documentElement.clientHeight,
  };

  return {
    title: document.title,
    lang: document.documentElement.lang || null,
    hasMain: Boolean(document.querySelector("main, [role=main]")),
    hasNav: Boolean(document.querySelector("nav, [role=navigation]")),
    hasSkipLink: Boolean(document.querySelector("a[href^='#']")),
    h1: headings.filter((heading) => heading.level === 1),
    headings: headings.slice(0, 40),
    headingOrder,
    images: {
      total: images.length,
      withoutAlt: images.filter((image) => !image.hasAttribute("alt")).length,
      emptyAlt: images.filter((image) => image.getAttribute("alt") === "").length,
    },
    buttons: { total: buttons.length, unlabeled: buttons.filter((button) => !accessibleName(button)).length },
    links: { total: links.length, unlabeled: links.filter((link) => !accessibleName(link)).length, generic: genericLinks.length },
    inputs: { total: inputs.length, unlabeled: unlabeledInputs.length, samples: unlabeledInputs.slice(0, 5) },
    interactive: interactive.length,
    duplicateIds,
    tinyText: tinyText.slice(0, 20),
    overflow,
    landmarks: {
      header: Boolean(document.querySelector("header, [role=banner]")),
      footer: Boolean(document.querySelector("footer, [role=contentinfo]")),
      aside: Boolean(document.querySelector("aside, [role=complementary]")),
    },
  };
}

function collectStyles(selectors) {
  const read = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName.toLowerCase(),
      classes: (element.getAttribute("class") ?? "").slice(0, 120),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      color: style.color,
      backgroundColor: style.backgroundColor,
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing,
      padding: style.padding,
      margin: style.margin,
      borderRadius: style.borderRadius,
      borderColor: style.borderColor,
      boxShadow: style.boxShadow,
      transition: style.transition,
      display: style.display,
      gap: style.gap,
      zIndex: style.zIndex,
    };
  };
  const out = {};
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    if (!element) continue;
    out[selector] = read(element);
  }
  return out;
}

function collectMetrics() {
  const isVisible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 1 && rect.height > 1 && style.visibility !== "hidden" && style.display !== "none";
  };

  const colors = new Set();
  const backgrounds = new Set();
  const fonts = new Set();
  const sizes = new Set();
  const radii = new Set();
  const shadows = new Set();
  const durations = new Set();
  const candidates = [...document.querySelectorAll("body *")]
    .filter((element) => isVisible(element) && !/^(SCRIPT|STYLE|LINK|META)$/.test(element.tagName))
    .slice(0, 1500);

  for (const element of candidates) {
    const style = getComputedStyle(element);
    if (style.color) colors.add(style.color);
    if (style.backgroundColor && style.backgroundColor !== "rgba(0, 0, 0, 0)") backgrounds.add(style.backgroundColor);
    if (style.fontFamily) fonts.add(style.fontFamily);
    if (style.fontSize) sizes.add(style.fontSize);
    if (style.borderRadius && style.borderRadius !== "0px") radii.add(style.borderRadius);
    if (style.boxShadow && style.boxShadow !== "none") shadows.add(style.boxShadow);
    if (style.transitionDuration && style.transitionDuration !== "0s") durations.add(style.transitionDuration);
  }

  const animations = typeof document.getAnimations === "function" ? document.getAnimations() : [];

  return {
    elementsScanned: candidates.length,
    uniqueTextColors: colors.size,
    uniqueBackgrounds: backgrounds.size,
    uniqueFontFamilies: fonts.size,
    uniqueFontSizes: sizes.size,
    uniqueRadii: radii.size,
    uniqueShadows: shadows.size,
    animationDurations: durations.size,
    runningAnimations: animations.length,
    textColors: [...colors].slice(0, 30),
    backgrounds: [...backgrounds].slice(0, 30),
    fontFamilies: [...fonts].slice(0, 12),
    fontSizes: [...sizes].slice(0, 20),
    radii: [...radii].slice(0, 20),
    durations: [...durations].slice(0, 12),
  };
}

/**
 * Sample frame deltas while scrolling and while hovering interactive elements.
 * @param {any} page
 * @param {{ scrollSteps?: number }} fps
 */
async function measureFps(page, fps) {
  const scrollSteps = Math.max(1, Math.min(fps.scrollSteps ?? 14, 60));

  const sample = await page.evaluate(async (steps) => {
    const state = { frames: [], longTasks: [] };
    let observer = null;
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks.push({ start: Math.round(entry.startTime), duration: Math.round(entry.duration) });
        }
      });
      observer.observe({ entryTypes: ["longtask"] });
    } catch {
      observer = null;
    }

    let running = true;
    let last = performance.now();
    const tick = (now) => {
      state.frames.push(now - last);
      last = now;
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    const total = Math.max(document.documentElement.scrollHeight - window.innerHeight, 1);
    for (let step = 1; step <= steps; step += 1) {
      window.scrollTo({ top: Math.round((total * step) / steps), behavior: "instant" });
      await new Promise((resolve) => setTimeout(resolve, 140));
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    running = false;
    observer?.disconnect();
    return state;
  }, scrollSteps);

  const frames = sample.frames.filter((value) => Number.isFinite(value) && value > 0).slice(1);
  const sorted = [...frames].sort((a, b) => a - b);
  const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : null;
  const longTasks = sample.longTasks;

  return {
    frames: frames.length,
    p50FrameMs: round(sorted[Math.floor(sorted.length * 0.5)] ?? null),
    p95FrameMs: round(p95),
    maxFrameMs: round(sorted[sorted.length - 1] ?? null),
    framesOver50Ms: frames.filter((value) => value > 50).length,
    longTasks: longTasks.length,
    maxLongTaskMs: longTasks.reduce((max, task) => Math.max(max, task.duration), 0),
    longTaskDetails: longTasks.slice(0, 10),
    scrolled: scrollSteps,
  };
}

/**
 * @param {any} browser
 * @param {string} url
 * @param {any} config
 */
async function measureReducedMotion(browser, url, config) {
  const context = await browser.newContext({
    viewport: config.viewport ?? { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForTimeout(500);
    const data = await page.evaluate(() => {
      const animations = typeof document.getAnimations === "function" ? document.getAnimations() : [];
      return {
        animationsRunning: animations.length,
        samples: animations.slice(0, 8).map((animation) => ({
          name: animation.animationName ?? animation.constructor.name,
          duration: animation.effect?.getTiming?.().duration ?? null,
          iterations: animation.effect?.getTiming?.().iterations ?? null,
        })),
        mediaMatches: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      };
    });
    return data;
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

/**
 * @param {any} page
 * @param {{ tags?: string[], impacts?: string[] }} axeConfig
 */
async function runAxe(page, axeConfig) {
  const axeEntry = resolveModule("axe-core", RESOLVE_ROOTS);
  if (!axeEntry) return { available: false, reason: "axe-core not installed", hint: "npm i -D axe-core" };
  const dir = path.dirname(axeEntry);
  const script = [path.join(dir, "axe.min.js"), path.join(dir, "axe.js")].find((file) => fs.existsSync(file));
  if (!script) return { available: false, reason: "axe-core dist missing" };

  report.axe.available = true;
  await page.addScriptTag({ path: script });

  const tags = axeConfig.tags ?? ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
  const impacts = axeConfig.impacts ?? ["critical", "serious"];

  const result = await page.evaluate(
    async ({ tags: tagList, impacts: impactList }) => {
      const axe = window.axe;
      if (!axe) return { available: false, reason: "axe not injected" };
      const raw = await axe.run(document, {
        runOnly: { type: "tag", values: tagList },
        resultTypes: ["violations", "incomplete"],
      });
      const normalize = (violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        description: violation.description,
        helpUrl: violation.helpUrl,
        nodes: violation.nodes.slice(0, 6).map((node) => ({
          target: node.target.join(" "),
          html: (node.html ?? "").slice(0, 200),
          summary: (node.failureSummary ?? "").replace(/\s+/g, " ").slice(0, 240),
        })),
        nodeCount: violation.nodes.length,
      });
      return {
        available: true,
        violations: raw.violations.map(normalize),
        blocking: raw.violations.filter((violation) => impactList.includes(violation.impact)).map(normalize),
        incomplete: raw.incomplete.slice(0, 5).map((item) => item.id),
        passes: raw.passes.length,
      };
    },
    { tags, impacts },
  );

  return result;
}

/* -------------------------------------------------------------------------- */
/* Plumbing                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} name
 * @param {() => Promise<any>} fn
 */
async function section(name, fn) {
  try {
    return await fn();
  } catch (error) {
    return { error: `${name}: ${error?.message ?? error}` };
  }
}

/**
 * @param {string} name
 * @param {string[]} roots
 */
function resolveModule(name, roots) {
  for (const root of roots) {
    if (!root) continue;
    try {
      const require = createRequire(path.join(root, "package.json"));
      return require.resolve(name);
    } catch {
      /* try next */
    }
  }
  return null;
}

function round(value) {
  return value == null ? null : Math.round(value * 10) / 10;
}

function finish(code) {
  report.durationMs = Date.now() - started;
  const out = config.out ?? path.join(process.cwd(), ".ui", "gate", "browser.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  process.stdout.write(`ui-anything browser audit → ${out}\n`);
  if (report.fatal) process.stderr.write(`ui-anything browser audit fatal: ${report.fatal}\n`);
  process.exit(code);
}
