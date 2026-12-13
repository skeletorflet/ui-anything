/**
 * Script checks: typecheck, lint, build.
 *
 * A gate that cannot run a check must say so out loud (`skip` + reason +
 * install hint) instead of pretending the project is healthy.
 */

import path from "node:path";
import { exists, localBin, runShell, which } from "../util.mjs";

/**
 * @typedef {import("./tokens.mjs").Finding} Finding
 */

const CONFIG_FILES = {
  lint: [
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc",
    "biome.json",
    "biome.jsonc",
  ],
  typecheck: ["tsconfig.json", "jsconfig.json"],
};

/**
 * @param {"typecheck" | "lint" | "build"} kind
 * @param {{ cwd: string, project: any, timeoutMs?: number, stream?: boolean }} options
 */
export async function checkScript(kind, options) {
  const started = Date.now();
  const { cwd, project } = options;
  const stack = project?.stack ?? {};
  const pm = stack.packageManager ?? "npm";
  const scripts = stack.scripts ?? {};

  const resolved = await resolveCommand(kind, { cwd, pm, scripts, stack });
  if (!resolved) {
    return {
      id: kind,
      label: labelFor(kind),
      status: /** @type {const} */ ("skip"),
      durationMs: Date.now() - started,
      summary: `no ${kind} command detected`,
      findings: [],
      details: {
        reason: `No package.json script and no local toolchain for ${kind}.`,
        hint:
          kind === "typecheck"
            ? "Add a `typecheck` script (`tsc --noEmit`) or a tsconfig.json."
            : kind === "lint"
              ? "Add a `lint` script and a config (eslint/biome)."
              : "Add a `build` script so the gate can prove the app compiles.",
      },
    };
  }

  const result = await runShell(resolved.command, {
    cwd,
    timeoutMs: options.timeoutMs ?? 10 * 60_000,
    stream: options.stream === true,
  });

  const passed = result.code === 0;
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
  const errorLines = extractErrors(output);

  return {
    id: kind,
    label: labelFor(kind),
    status: passed ? /** @type {const} */ ("pass") : "fail",
    durationMs: Date.now() - started,
    summary: passed
      ? `\`${resolved.command}\` clean`
      : `\`${resolved.command}\` exited ${result.code ?? result.signal} with ${errorLines.length} error line(s)`,
    findings: passed
      ? []
      : errorLines.slice(0, 30).map((line) => ({
          severity: /** @type {const} */ ("error"),
          rule: kind,
          message: line.text,
          file: line.file,
          line: line.line,
        })),
    details: {
      command: resolved.command,
      exitCode: result.code,
      signal: result.signal,
      ...(passed ? {} : { output: output.slice(-12_000), errorLines: errorLines.slice(0, 60) }),
    },
  };
}

/**
 * @param {"typecheck" | "lint" | "build"} kind
 * @param {{ cwd: string, pm: string, scripts: Record<string, string>, stack: any }} context
 * @returns {Promise<{ command: string, reason: string } | null>}
 */
async function resolveCommand(kind, context) {
  const { cwd, pm, scripts } = context;
  const run = (/** @type {string} */ name) =>
    pm === "npm" ? `npm run ${name}` : `${pm} run ${name}`;

  const declared =
    kind === "typecheck"
      ? ["typecheck", "type-check", "tsc", "check-types"]
      : kind === "lint"
        ? ["lint", "eslint", "check"]
        : ["build", "compile"];

  for (const name of declared) {
    if (typeof scripts[name] === "string") return { command: run(name), reason: `package.json scripts.${name}` };
  }

  if (kind === "typecheck") {
    const hasConfig = CONFIG_FILES.typecheck.some((file) => exists(path.join(cwd, file)));
    if (!hasConfig) return null;
    const tsc = localBin("tsc", cwd);
    if (tsc) return { command: quote(tsc) + " --noEmit", reason: "local tsc" };
    if (await which("tsc")) return { command: "tsc --noEmit", reason: "global tsc" };
    return null;
  }

  if (kind === "lint") {
    const hasConfig = CONFIG_FILES.lint.some((file) => exists(path.join(cwd, file)));
    if (!hasConfig) return null;
    const eslint = localBin("eslint", cwd);
    if (eslint) return { command: `${quote(eslint)} .`, reason: "local eslint" };
    const biome = localBin("biome", cwd);
    if (biome) return { command: `${quote(biome)} check .`, reason: "local biome" };
    return null;
  }

  return null;
}

/**
 * @param {string} file
 */
function quote(file) {
  return /\s/.test(file) ? `"${file}"` : file;
}

/**
 * @param {string} kind
 */
function labelFor(kind) {
  return kind === "typecheck" ? "Typecheck" : kind === "lint" ? "Lint" : "Build";
}

/**
 * Pick the lines an agent can act on: compiler/linter errors, not the banner.
 * @param {string} output
 */
export function extractErrors(output) {
  /** @type {Array<{ text: string, file?: string, line?: number }>} */
  const errors = [];
  const seen = new Set();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.trim() === "") continue;
    const isError = /(\berror\b|\bError:|\berror TS\d+|\bFailed to compile|\bfailed\b|\b✖\b|\b✗\b)/.test(line) && !/0 errors/i.test(line);
    if (!isError) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    const location = line.match(/^(?:\.\/)?([^\s:(]+)[:(](\d+)(?:[,:](\d+))?\)?:/);
    errors.push({
      text: line.slice(0, 400),
      file: location?.[1],
      line: location?.[2] ? Number(location[2]) : undefined,
    });
    if (errors.length >= 80) break;
  }
  return errors;
}
