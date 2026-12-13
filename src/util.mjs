/**
 * Small, dependency-free helpers shared by every ui-anything module.
 *
 * Nothing in here imports a third-party package: the CLI must run inside any
 * project, with any package manager, on Windows/macOS/Linux, before the target
 * app has installed a single dev dependency.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/* -------------------------------------------------------------------------- */
/* Terminal output                                                            */
/* -------------------------------------------------------------------------- */

const NO_COLOR = process.env.NO_COLOR != null || process.env.TERM === "dumb";

const CODES = {
  reset: 0,
  bold: 1,
  dim: 2,
  red: 31,
  green: 32,
  yellow: 33,
  blue: 34,
  magenta: 35,
  cyan: 36,
  gray: 90,
};

/**
 * Wrap text in ANSI color when the terminal supports it.
 * @param {keyof typeof CODES} color
 * @param {string} text
 */
export function paint(color, text) {
  if (NO_COLOR) return text;
  return `\u001b[${CODES[color]}m${text}\u001b[${CODES.reset}m`;
}

/** @param {string} text */
export const dim = (text) => paint("dim", text);
/** @param {string} text */
export const bold = (text) => paint("bold", text);
/** @param {string} text */
export const green = (text) => paint("green", text);
/** @param {string} text */
export const red = (text) => paint("red", text);
/** @param {string} text */
export const yellow = (text) => paint("yellow", text);
/** @param {string} text */
export const cyan = (text) => paint("cyan", text);
/** @param {string} text */
export const gray = (text) => paint("gray", text);

/**
 * Structured, greppable log lines. Machine-readable prefixes are deliberate:
 * agents parse this text, so `ui-anything gate` never prints prose without a
 * `PASS`/`FAIL`/`SKIP` marker.
 * @param {string} message
 */
export function say(message) {
  process.stdout.write(`${message}\n`);
}

/** @param {string} message */
export function info(message) {
  say(`${gray("·")} ${message}`);
}

/** @param {string} message */
export function ok(message) {
  say(`${green("✓")} ${message}`);
}

/** @param {string} message */
export function warn(message) {
  process.stderr.write(`${yellow("!")} ${message}\n`);
}

/** @param {string} message */
export function fail(message) {
  process.stderr.write(`${red("✗")} ${message}\n`);
}

/** @param {string} title */
export function heading(title) {
  say(`\n${bold(title)}`);
}

/** @param {string} message */
export function section(message) {
  say(`${cyan("▸")} ${bold(message)}`);
}

/* -------------------------------------------------------------------------- */
/* Filesystem                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} file
 * @returns {string | null}
 */
export function readText(file) {
  try {
    return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * @param {string} file
 * @param {unknown} fallback
 */
export function readJson(file, fallback = null) {
  const text = readText(file);
  if (text == null || text.trim() === "") return fallback;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in ${file}: ${/** @type {Error} */ (error).message}`);
  }
}

/**
 * @param {string} file
 * @param {unknown} value
 */
export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * @param {string} file
 * @param {string} content
 */
export function writeText(file, content) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, content, "utf8");
}

/** @param {string} dir */
export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** @param {string} file */
export function exists(file) {
  return fs.existsSync(file);
}

/**
 * Walk a directory, skipping noise. Yields absolute file paths.
 * @param {string} root
 * @param {{ ignore?: RegExp, maxFiles?: number }} [options]
 * @returns {string[]}
 */
export function walk(root, options = {}) {
  const ignore =
    options.ignore ??
    /(^|[/\\])(node_modules|\.git|dist|build|\.next|\.nuxt|\.svelte-kit|out|coverage|\.turbo|\.cache|__pycache__|venv|\.venv)([/\\]|$)/;
  const maxFiles = options.maxFiles ?? 20000;
  /** @type {string[]} */
  const files = [];
  /** @type {string[]} */
  const stack = [root];

  while (stack.length > 0 && files.length < maxFiles) {
    const dir = /** @type {string} */ (stack.pop());
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (ignore.test(full)) continue;
        stack.push(full);
      } else if (entry.isFile()) {
        files.push(full);
        if (files.length >= maxFiles) break;
      }
    }
  }
  return files;
}

/**
 * Find the first ancestor (or self) containing one of the given names.
 * @param {string} start
 * @param {string[]} names
 * @returns {string | null} directory, or null
 */
export function findUp(start, names) {
  let dir = path.resolve(start);
  for (;;) {
    for (const name of names) {
      if (fs.existsSync(path.join(dir, name))) return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/* -------------------------------------------------------------------------- */
/* Processes                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Run a command without a shell. Never throws on a non-zero exit code: the gate
 * has to keep inspecting other checks after one of them fails.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, input?: string, timeoutMs?: number, env?: NodeJS.ProcessEnv, stream?: boolean }} [options]
 * @returns {Promise<{ code: number | null, signal: NodeJS.Signals | null, stdout: string, stderr: string, durationMs: number, spawnError?: string }>}
 */
export function run(command, args, options = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    /** @type {import("node:child_process").ChildProcessWithoutNullStreams} */
    let child;
    try {
      child = /** @type {any} */ (
        spawn(command, args, {
          cwd: options.cwd,
          env: { ...process.env, ...(options.env ?? {}), FORCE_COLOR: "0", CI: "1" },
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          shell: false,
        })
      );
    } catch (error) {
      resolve({
        code: -1,
        signal: null,
        stdout: "",
        stderr: "",
        durationMs: Date.now() - started,
        spawnError: /** @type {Error} */ (error).message,
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (/** @type {any} */ payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...payload, durationMs: Date.now() - started });
    };

    const timer = setTimeout(
      () => {
        try {
          killTree(child);
        } catch {
          /* ignore */
        }
        stderr += `\n[ui-anything] timeout after ${options.timeoutMs}ms\n`;
      },
      options.timeoutMs ?? 15 * 60 * 1000,
    );

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (!options.stream) return;
      const sink = options.stream === true ? process.stdout : options.stream;
      sink.write(chunk);
    });
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) =>
      finish({ code: -1, signal: null, stdout, stderr, spawnError: error.message }),
    );
    child.on("close", (code, signal) => {
      // Keep the tail, never an unbounded transcript in .ui/gate/last.json.
      finish({ code, signal, stdout: tail(stdout, 200_000), stderr: tail(stderr, 60_000) });
    });

    if (options.input != null) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

/**
 * Run a shell command (needed for npm scripts declared as `next dev`,
 * `vite --port 4000`, and other strings with arguments).
 * @param {string} command
 * @param {{ cwd?: string, timeoutMs?: number, env?: NodeJS.ProcessEnv, stream?: boolean }} [options]
 */
export async function runShell(command, options = {}) {
  const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
  const args =
    process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];
  return run(shell, args, options);
}

/**
 * @param {string} text
 * @param {number} limit
 */
export function tail(text, limit) {
  return text.length <= limit ? text : `…\n${text.slice(-limit)}`;
}

/**
 * Kill a process and its descendants (npm scripts spawn children).
 * @param {import("node:child_process").ChildProcess} child
 */
export function killTree(child) {
  if (child.pid == null) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      child.kill("SIGKILL");
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/**
 * Every match for an executable on PATH, in order. On Windows this matters:
 * `where pi` returns the sh shim, the `.cmd` shim and sometimes the real `.exe`.
 * @param {string} command
 * @returns {Promise<string[]>}
 */
export async function whichAll(command) {
  const probe = process.platform === "win32" ? "where" : "which";
  const args = process.platform === "win32" ? [command] : ["-a", command];
  const result = await run(probe, args, { timeoutMs: 8000 });
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * First match for an executable on PATH.
 * @param {string} command
 */
export async function which(command) {
  const matches = await whichAll(command);
  return matches.length > 0 ? matches[0] : null;
}

/**
 * Resolve an executable from the project's node_modules/.bin before PATH.
 * @param {string} name
 * @param {string} cwd
 */
export function localBin(name, cwd) {
  const binDir = path.join(cwd, "node_modules", ".bin");
  const candidates =
    process.platform === "win32"
      ? [`${name}.cmd`, `${name}.exe`, name]
      : [name];
  for (const candidate of candidates) {
    const full = path.join(binDir, candidate);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Argument parsing                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Tiny flag parser. Supports `--flag`, `--flag=value`, `--flag value`,
 * `--no-flag`, short aliases and repeated flags.
 *
 * @param {string[]} argv
 * @param {{ aliases?: Record<string, string>, lists?: string[], booleans?: string[] }} [spec]
 * @returns {{ _: string[], flags: Record<string, string | boolean | string[]> }}
 */
export function parseArgs(argv, spec = {}) {
  /** @type {Record<string, string | boolean | string[]>} */
  const flags = {};
  /** @type {string[]} */
  const positional = [];
  const aliases = spec.aliases ?? {};
  const lists = new Set(spec.lists ?? []);
  const booleans = new Set(spec.booleans ?? []);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      positional.push(arg);
      continue;
    }
    const isShort = !arg.startsWith("--");
    let key = isShort ? arg.slice(1) : arg.slice(2);
    key = aliases[key] ?? key;

    if (key.startsWith("no-") && booleans.has(key.slice(3))) {
      flags[key.slice(3)] = false;
      continue;
    }

    const eq = key.indexOf("=");
    if (eq !== -1) {
      const value = key.slice(eq + 1);
      key = key.slice(0, eq);
      if (lists.has(key)) {
        pushList(flags, key, value);
      } else {
        flags[key] = value;
      }
      continue;
    }

    if (booleans.has(key)) {
      flags[key] = true;
      continue;
    }

    const next = argv[i + 1];
    const takesValue = next != null && !next.startsWith("-");
    const value = takesValue ? next : "true";
    if (takesValue) i += 1;
    if (lists.has(key)) pushList(flags, key, value);
    else flags[key] = value;
  }

  return { _: positional, flags };
}

/**
 * @param {Record<string, string | boolean | string[]>} flags
 * @param {string} key
 * @param {string} value
 */
function pushList(flags, key, value) {
  const current = flags[key];
  const list = Array.isArray(current) ? current : typeof current === "string" ? [current] : [];
  list.push(...value.split(",").map((part) => part.trim()).filter(Boolean));
  flags[key] = list;
}

/**
 * @param {Record<string, string | boolean | string[]>} flags
 * @param {string} key
 * @returns {string[]}
 */
export function listFlag(flags, key) {
  const value = flags[key];
  if (value == null || value === false) return [];
  return Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [String(value)];
}

/**
 * @param {Record<string, string | boolean | string[]>} flags
 * @param {string} key
 * @returns {string | undefined}
 */
export function stringFlag(flags, key) {
  const value = flags[key];
  if (typeof value === "string") return value;
  return undefined;
}

/**
 * @param {Record<string, string | boolean | string[]>} flags
 * @param {string} key
 */
export function boolFlag(flags, key) {
  const value = flags[key];
  if (value === undefined) return false;
  return value === true || value === "true" || value === "1";
}

/**
 * @param {Record<string, string | boolean | string[]>} flags
 * @param {string} key
 * @param {boolean} fallback
 */
export function boolFlagOr(flags, key, fallback) {
  const value = flags[key];
  if (value === undefined) return fallback;
  if (value === false) return false;
  return value === true || value === "true" || value === "1";
}

/* -------------------------------------------------------------------------- */
/* Misc                                                                       */
/* -------------------------------------------------------------------------- */

/** @param {string} value */
export function slugify(value) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);
}

/** @param {number} ms */
export function humanMs(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/** @param {number | null | undefined} value */
export function money(value) {
  return value == null ? "—" : `$${value.toFixed(4)}`;
}

/** @param {string[]} lines */
export function bullets(lines) {
  return lines.map((line) => `- ${line}`).join("\n");
}

/**
 * Percentage delta with a sign, for baseline vs. final comparisons.
 * @param {number} before
 * @param {number} after
 */
export function delta(before, after) {
  const diff = after - before;
  if (before === 0) return diff === 0 ? "0%" : `${diff > 0 ? "+" : ""}${diff}`;
  const pct = Math.round((diff / before) * 100);
  return `${pct > 0 ? "+" : ""}${pct}%`;
}

/**
 * Convert a glob-lite pattern to a RegExp. Supports `**`, `*`, `?` and leading
 * `!` for negation is handled by the caller.
 * @param {string} pattern
 */
export function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let out = "";
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    if (char === "*" && normalized[i + 1] === "*") {
      const slash = normalized[i + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else if (".+^${}()|[]\\".includes(char)) {
      out += `\\${char}`;
    } else {
      out += char;
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * @param {string} relativePath
 * @param {string[]} patterns
 */
export function matchesAny(relativePath, patterns) {
  return patterns.some((pattern) => globToRegExp(pattern).test(relativePath));
}

/* -------------------------------------------------------------------------- */
/* Interaction                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Ask a yes/no question. Non-interactive stdin answers with the default so the
 * CLI never hangs in CI; callers pass `--yes` to skip the question entirely.
 * @param {string} question
 * @param {{ defaultYes?: boolean }} [options]
 */
export async function confirm(question, options = {}) {
  const fallback = options.defaultYes ?? false;
  if (!process.stdin.isTTY || !process.stdout.isTTY) return fallback;
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const suffix = fallback ? " [Y/n] " : " [y/N] ";
    const answer = (await rl.question(`${question}${suffix}`)).trim().toLowerCase();
    if (answer === "") return fallback;
    return answer === "y" || answer === "yes" || answer === "s" || answer === "si";
  } finally {
    rl.close();
  }
}
