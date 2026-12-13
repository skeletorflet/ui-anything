/**
 * Token check — "is every visual value inside the system?"
 *
 * Two questions, both answerable from text:
 *   1. Do source files contain literal colors that bypass the token layer?
 *   2. Do the tokens themselves produce readable contrast pairs?
 */

import path from "node:path";
import { contrast, parseColor, requiredContrast, toHex } from "./color.mjs";
import { matchesAny, readText, walk } from "../util.mjs";

const SOURCE_RE = /\.(css|scss|sass|less|styl|vue|svelte|astro|tsx|jsx|ts|js|mjs|html|htm|mdx)$/i;
const IGNORE_RE =
  /(^|\/)(node_modules|\.git|dist|build|out|coverage|\.next|\.nuxt|\.svelte-kit|\.ui|storybook-static|public\/vendor)(\/|$)/i;

const COLOR_HEX = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi;
const COLOR_FN = /\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/gi;
const ARBITRARY_TAILWIND = /\[(?:#(?:[0-9a-f]{3,8})|rgba?\([^\]]*\)|hsla?\([^\]]*\))\]/gi;

/**
 * @typedef {Object} Finding
 * @property {"error" | "warning" | "info"} severity
 * @property {string} rule
 * @property {string} message
 * @property {string} [file]
 * @property {number} [line]
 * @property {string} [snippet]
 * @property {string} [help]
 */

/**
 * @param {{ cwd: string, gate: import("../protocol.mjs").GateConfig, tokens?: any }} options
 */
export function checkTokens({ cwd, gate, tokens }) {
  const config = gate.tokens ?? {};
  const started = Date.now();
  /** @type {Finding[]} */
  const findings = [];
  const ignore = ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*", "**/*.stories.*", "**/__snapshots__/**", ...(config.ignore ?? [])];

  const files = walk(cwd).filter((file) => {
    const relative = path.relative(cwd, file).split(path.sep).join("/");
    if (!SOURCE_RE.test(relative)) return false;
    if (IGNORE_RE.test(relative)) return false;
    if (isTokenSource(relative)) return false;
    if (ignore.length && matchesAny(relative, ignore)) return false;
    return true;
  });

  let colorLiterals = 0;
  let functionLiterals = 0;
  const filesWithFindings = new Set();

  for (const file of files) {
    const relative = path.relative(cwd, file).split(path.sep).join("/");
    const text = readText(file);
    if (text == null) continue;
    if (/ui-anything-allow-colors/.test(text.slice(0, 600))) continue;

    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const trimmed = line.trim();
      if (trimmed === "" || /^(\/\/|\*|\/\*|<!--|#\s|--)/.test(trimmed)) continue;
      if (trimmed.includes("ui-anything-ignore")) continue;

      const hexMatches = [...line.matchAll(COLOR_HEX)];
      const arbitrary = [...line.matchAll(ARBITRARY_TAILWIND)];
      const fnMatches = [...line.matchAll(COLOR_FN)];

      // A color function with only var()/calc() arguments is not a literal.
      const fnLiterals = fnMatches.filter((match) => {
        const tail = line.slice(match.index ?? 0);
        const close = tail.indexOf(")");
        const body = close === -1 ? tail : tail.slice(0, close);
        return /\d/.test(body);
      });

      for (const match of [...hexMatches, ...arbitrary]) {
        colorLiterals += 1;
        filesWithFindings.add(relative);
        findings.push({
          severity: config.strict === false ? "warning" : "error",
          rule: "hardcoded-color",
          message: `Hardcoded color ${match[0].slice(0, 32)} — use a token (var(--…) / theme value)`,
          file: relative,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          help: "Add the value to .ui/tokens.json (and your token layer), then reference the token name.",
        });
      }

      for (const match of fnLiterals) {
        functionLiterals += 1;
        filesWithFindings.add(relative);
        findings.push({
          severity: config.strict === false ? "warning" : "error",
          rule: "hardcoded-color-fn",
          message: `Literal color function ${match[0]} — use a token`,
          file: relative,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          help: "Move the value into the token layer.",
        });
      }

      if (config.reportRawPx) {
        const px = line.match(/\b(?:font-size|line-height|padding|margin|gap|border-radius)\s*:\s*([\d.]+)px/);
        if (px) {
          findings.push({
            severity: "warning",
            rule: "raw-px",
            message: `Raw px value ${px[1]}px outside the spacing/type scale`,
            file: relative,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
          });
        }
      }
    }
  }

  // Palette contrast: text-ish tokens against surface-ish tokens.
  const palette = tokens ?? {};
  const colors = { ...(palette.color ?? {}) };
  const pairs = [];
  for (const [name, value] of Object.entries(colors)) {
    if (typeof value !== "string" || !parseColor(value)) continue;
    if (!/(text|fg|foreground|on-|content|label|ink)/i.test(name)) continue;
    for (const [bgName, bgValue] of Object.entries(colors)) {
      if (typeof bgValue !== "string" || !parseColor(bgValue)) continue;
      if (!/(bg|background|surface|canvas|base|paper)/i.test(bgName)) continue;
      const ratio = contrast(value, bgValue);
      if (ratio == null) continue;
      const required = (gate.tokens?.minContrast ?? 4.5);
      pairs.push({ text: name, background: bgName, ratio, required });
      if (ratio < required) {
        findings.push({
          severity: "error",
          rule: "contrast",
          message: `Token contrast ${name} on ${bgName} is ${ratio}:1 (needs ${required}:1)`,
          help: `Darken/lighten the pair in .ui/tokens.json. ${toHex(parseColor(value))} on ${toHex(parseColor(bgValue))}.`,
        });
      }
    }
  }

  const errors = findings.filter((finding) => finding.severity === "error");
  const contrastFailures = findings.filter((finding) => finding.rule === "contrast").length;
  const allowed = config.maxHardcodedColors ?? 0;
  const hardcoded = colorLiterals + functionLiterals;
  const failed = errors.length > 0 || hardcoded > allowed;

  return {
    id: "tokens",
    label: "Design tokens",
    status: failed ? /** @type {const} */ ("fail") : hardcoded > 0 || findings.length > 0 ? "warn" : "pass",
    durationMs: Date.now() - started,
    summary: failed
      ? `${hardcoded} hardcoded color${hardcoded === 1 ? "" : "s"} across ${filesWithFindings.size} file(s)${contrastFailures ? ` · ${contrastFailures} contrast pair(s) below 4.5:1` : ""}`
      : hardcoded > 0
        ? `${hardcoded} hardcoded color(s) (allowed: ${allowed})`
        : "no hardcoded colors; palette contrast checked",
    findings,
    details: {
      filesScanned: files.length,
      colors: colorLiterals,
      colorFunctions: functionLiterals,
      hardcoded,
      maxHardcodedColors: allowed,
      filesWithFindings: [...filesWithFindings].slice(0, 60),
      contrastPairs: pairs,
      tokenCount: Object.keys(colors).length,
    },
  };
}

/**
 * A token source is allowed to contain literals: that is its job.
 * @param {string} relative
 */
export function isTokenSource(relative) {
  const name = path.basename(relative).toLowerCase();
  if (/^(tokens?|theme|variables?|design-tokens?|palette|colors?)[.-]/.test(name)) return true;
  if (name === "tailwind.config.js" || name === "tailwind.config.ts" || name === "tailwind.config.mjs" || name === "tailwind.config.cjs") return true;
  if (/\.tokens\.(ts|js|mjs|json|css|scss)$/.test(name)) return true;
  if (/(^|\/)(tokens|design-tokens|theme)\//.test(relative.toLowerCase())) return true;
  return false;
}

export { requiredContrast };
