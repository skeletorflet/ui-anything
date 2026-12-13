/**
 * Motion check — the boring rules that prevent jank, enforced as text.
 *
 *  - Only `transform` and `opacity` are composited. Everything else is a
 *    warning at best and a layout thrash at worst.
 *  - `prefers-reduced-motion` must be honoured if anything moves.
 *  - No `transition: all`, no animating width/height/top/left in keyframes or
 *    in JS-driven animations.
 */

import path from "node:path";
import { matchesAny, readText, walk } from "../util.mjs";

const SCAN_RE = /\.(css|scss|sass|less|styl|vue|svelte|astro|tsx|jsx|ts|js|mjs|html)$/i;
const IGNORE_RE =
  /(^|\/)(node_modules|\.git|dist|build|out|coverage|\.next|\.nuxt|\.svelte-kit|\.ui|storybook-static)(\/|$)/i;

/** Layout / paint properties that must never be animated frame by frame. */
const LAYOUT_PROPS = new Set([
  "width",
  "height",
  "top",
  "left",
  "right",
  "bottom",
  "inset",
  "margin",
  "margin-top",
  "margin-left",
  "margin-right",
  "margin-bottom",
  "padding",
  "padding-top",
  "padding-left",
  "padding-right",
  "padding-bottom",
  "font-size",
  "line-height",
  "letter-spacing",
  "gap",
  "grid-template-rows",
  "grid-template-columns",
  "flex-basis",
  "max-height",
  "min-height",
  "border-width",
]);

const PAINT_PROPS = new Set([
  "box-shadow",
  "filter",
  "backdrop-filter",
  "background-position",
  "border-color",
  "color",
  "background-color",
  "clip-path",
  "text-shadow",
  "mask-position",
]);

const ALLOWED_PROPS = new Set(["transform", "opacity", "translate", "scale", "rotate"]);

/**
 * @typedef {import("./tokens.mjs").Finding} Finding
 */

/**
 * @param {{ cwd: string, gate: import("../protocol.mjs").GateConfig, stack?: any }} options
 */
export function checkMotion({ cwd, gate, stack }) {
  const started = Date.now();
  const config = gate.motion ?? {};
  /** @type {Finding[]} */
  const findings = [];
  const ignore = ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*", ...(config.ignore ?? [])];

  const files = walk(cwd).filter((file) => {
    const relative = path.relative(cwd, file).split(path.sep).join("/");
    if (!SCAN_RE.test(relative) || IGNORE_RE.test(relative)) return false;
    return !(ignore.length > 0 && matchesAny(relative, ignore));
  });

  /** @type {Set<string>} */
  const durations = new Set();
  /** @type {Set<string>} */
  const easings = new Set();
  let transitionCount = 0;
  let keyframeCount = 0;
  let hasReducedMotionBlock = false;

  for (const file of files) {
    const relative = path.relative(cwd, file).split(path.sep).join("/");
    const text = readText(file);
    if (text == null) continue;
    if (/prefers-reduced-motion/i.test(text)) hasReducedMotionBlock = true;
    if (/\b(transition|animation)\s*:/i.test(text) === false && !/animate\s*=/.test(text)) continue;

    const lines = text.split("\n");
    let insideKeyframes = false;
    let keyframeName = "";
    let keyframeDepth = 0;

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
      if (trimmed.includes("ui-anything-ignore")) continue;

      const keyframeStart = trimmed.match(/@keyframes\s+([\w-]+)/);
      if (keyframeStart) {
        insideKeyframes = true;
        keyframeName = keyframeStart[1];
        keyframeDepth = 0;
        keyframeCount += 1;
      }
      if (insideKeyframes) {
        keyframeDepth += (line.match(/\{/g) ?? []).length;
        keyframeDepth -= (line.match(/\}/g) ?? []).length;
        const property = trimmed.match(/^([a-z-]+)\s*:\s*[^;]+;?$/i);
        if (property && LAYOUT_PROPS.has(property[1].toLowerCase())) {
          findings.push({
            severity: config.forbidLayoutAnimations === false ? "warning" : "error",
            rule: "keyframe-layout",
            message: `@keyframes ${keyframeName} animates \`${property[1]}\` — animate transform/opacity instead`,
            file: relative,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
            help: "Translate/scale with transform, or use FLIP for reflow-dependent movement.",
          });
        }
        if (keyframeDepth <= 0 && !trimmed.endsWith("{")) insideKeyframes = false;
        continue;
      }

      for (const match of line.matchAll(/\btransition(?:-property)?\s*:\s*([^;{}]+)/gi)) {
        transitionCount += 1;
        const value = match[1].trim();
        if (/\ball\b/i.test(value)) {
          findings.push({
            severity: "warning",
            rule: "transition-all",
            message: "`transition: all` animates unintended properties — list them explicitly",
            file: relative,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
          });
        }
        for (const property of propertyList(value)) {
          if (LAYOUT_PROPS.has(property)) {
            findings.push({
              severity: config.forbidLayoutAnimations === false ? "warning" : "error",
              rule: "non-composited-transition",
              message: `Transitioning \`${property}\` triggers layout — animate transform/opacity`,
              file: relative,
              line: index + 1,
              snippet: trimmed.slice(0, 120),
              help: "e.g. scale via transform: scale(…) instead of width/height; translate instead of top/left.",
            });
          } else if (PAINT_PROPS.has(property)) {
            findings.push({
              severity: "warning",
              rule: "paint-transition",
              message: `Transitioning \`${property}\` repaints; acceptable for small surfaces only`,
              file: relative,
              line: index + 1,
              snippet: trimmed.slice(0, 120),
            });
          }
        }
        for (const duration of value.match(/\b\d+(?:\.\d+)?m?s\b/g) ?? []) durations.add(duration);
        for (const easing of value.match(/\b[a-z-]*\([^)]*\)|ease(?:-in|-out|-in-out)?|linear|steps\([^)]*\)/gi) ?? []) {
          easings.add(easing);
        }
      }

      for (const match of line.matchAll(/\banimation(?:-name|-duration)?\s*:\s*([^;{}]+)/gi)) {
        for (const duration of match[1].match(/\b\d+(?:\.\d+)?m?s\b/g) ?? []) durations.add(duration);
      }

      const jsLayout = line.match(/\b(?:animate|initial|whileHover|whileTap|variants)\s*=\s*\{\{([\s\S]{0,200})/);
      if (jsLayout) {
        for (const property of Object.keys(parseShorthand(jsLayout[1]))) {
          if (LAYOUT_PROPS.has(property)) {
            findings.push({
              severity: config.forbidLayoutAnimations === false ? "warning" : "error",
              rule: "js-layout-animation",
              message: `Binding animates \`${property}\` — use transform/opacity, or Framer Motion's layout prop so the browser composites`,
              file: relative,
              line: index + 1,
              snippet: trimmed.slice(0, 120),
            });
          }
        }
      }

      if (/\bgsap\.(?:to|from|fromTo)\s*\(/.test(line)) {
        const props = line.match(/\{\s*([^}]{0,200})\}/);
        if (props) {
          for (const property of Object.keys(parseShorthand(props[1]))) {
            if (LAYOUT_PROPS.has(property)) {
              findings.push({
                severity: "warning",
                rule: "gsap-layout-animation",
                message: `GSAP tween of \`${property}\` causes layout work — prefer x/y/scale`,
                file: relative,
                line: index + 1,
                snippet: trimmed.slice(0, 120),
              });
            }
          }
        }
      }
    }
  }

  const animationsExist = transitionCount > 0 || keyframeCount > 0 || Boolean(stack?.motion?.framerMotion);
  const respectsReducedMotion = hasReducedMotionBlock || Boolean(stack?.motion?.respectsReducedMotion);

  if (config.requireReducedMotion !== false && animationsExist && !respectsReducedMotion) {
    findings.push({
      severity: "error",
      rule: "missing-reduced-motion",
      message: "Animations exist but no `prefers-reduced-motion` handling was found",
      help: "Add `@media (prefers-reduced-motion: reduce) { *,*::before,*::after { animation-duration:.01ms !important; transition-duration:.01ms !important; } }` and gate JS motion behind useReducedMotion().",
    });
  }

  const errors = findings.filter((finding) => finding.severity === "error");
  const limit = config.maxFindings ?? 0;
  const failed = errors.length > limit;

  return {
    id: "motion",
    label: "Motion discipline",
    status: failed ? /** @type {const} */ ("fail") : findings.length > 0 ? "warn" : "pass",
    durationMs: Date.now() - started,
    summary: failed
      ? `${errors.length} blocking motion issue${errors.length === 1 ? "" : "s"}`
      : findings.length > 0
        ? `${findings.length} motion warning(s)`
        : `composited-only motion${respectsReducedMotion ? ", reduced-motion honoured" : ""}`,
    findings,
    details: {
      filesScanned: files.length,
      transitions: transitionCount,
      keyframes: keyframeCount,
      respectsReducedMotion,
      durations: [...durations].slice(0, 20),
      easings: [...easings].slice(0, 20),
    },
  };
}

/**
 * "transform .2s ease, opacity .3s linear" -> ["transform", "opacity"]
 * @param {string} value
 */
function propertyList(value) {
  return value
    .split(",")
    .map((part) => part.trim().split(/\s+/)[0]?.toLowerCase())
    .filter((part) => part && !/^[\d.]/.test(part));
}

/**
 * Pull top-level-ish keys out of an object literal excerpt.
 * @param {string} body
 */
function parseShorthand(body) {
  /** @type {Record<string, string>} */
  const keys = {};
  for (const match of body.matchAll(/([A-Za-z][\w-]*)\s*:/g)) {
    keys[match[1].toLowerCase()] = "";
  }
  return keys;
}
