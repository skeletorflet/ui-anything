/**
 * Stack detection.
 *
 * The Scout agent reads this output, but the CLI needs the same facts for the
 * gate (which scripts to run, which port to probe, which files are tokens).
 * One detector, two consumers: no drift between what the agent believes and
 * what the gate measures.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { readJson, walk, exists } from "./util.mjs";

/** @typedef {ReturnType<typeof detectStack>} Stack */

const SOURCE_EXT = /\.(tsx?|jsx?|mjs|cjs|vue|svelte|astro|css|scss|sass|less|html)$/i;
const CODE_EXT = /\.(tsx?|jsx?|mjs|cjs|vue|svelte|astro)$/i;

/**
 * @param {string} cwd
 */
export function detectStack(cwd = process.cwd()) {
  const pkgPath = path.join(cwd, "package.json");
  /** @type {any} */
  const pkg = readJson(pkgPath, null) ?? {};
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const scripts = { ...(pkg.scripts ?? {}) };
  const files = walk(cwd, { ignore: undefined });
  const rel = (file) => path.relative(cwd, file).split(path.sep).join("/");

  const sourceFiles = files.filter((file) => SOURCE_EXT.test(file));
  const codeFiles = files.filter((file) => CODE_EXT.test(file));

  const framework = detectFramework(deps, files, rel);
  const styling = detectStyling(deps, sourceFiles);
  const motion = detectMotion(deps, sourceFiles);
  const tokens = detectTokens(cwd, files, rel, pkg);
  const routes = detectRoutes(cwd, files, rel);
  const components = detectComponents(codeFiles, rel);

  const packageManager = detectPackageManager(cwd);
  const devCommand = scripts.dev ?? scripts.start ?? scripts.serve ?? null;
  const devScript = ["dev", "start", "serve"].find((name) => typeof scripts[name] === "string") ?? null;
  const port = detectPort(devCommand) ?? framework.defaultPort;
  const runner = packageManager === "yarn" ? "yarn" : packageManager === "bun" ? "bun run" : `${packageManager} run`;
  const serveCommand = devScript ? `${runner} --silent ${devScript}` : null;

  return {
    detectedAt: new Date().toISOString(),
    root: cwd,
    packageName: pkg.name ?? null,
    packageManager,
    scripts,
    framework,
    styling,
    motion,
    tokens,
    routes,
    components,
    counts: {
      sourceFiles: sourceFiles.length,
      codeFiles: codeFiles.length,
      cssFiles: sourceFiles.filter((file) => /\.(css|scss|sass|less)$/.test(file)).length,
    },
    commands: {
      install: packageManager === "pnpm" ? "pnpm install" : packageManager === "yarn" ? "yarn" : packageManager === "bun" ? "bun install" : "npm install",
      dev: devCommand,
      devScript,
      serve: serveCommand,
      build: scripts.build ?? null,
      typecheck: scripts.typecheck ?? scripts["type-check"] ?? scripts.tsc ?? null,
      lint: scripts.lint ?? null,
      test: scripts.test ?? null,
      preview: scripts.preview ?? scripts.start ?? null,
    },
    devUrl: port ? `http://localhost:${port}` : null,
  };
}

/**
 * @param {Record<string, string>} deps
 * @param {string[]} files
 * @param {(file: string) => string} rel
 */
function detectFramework(deps, files, rel) {
  const has = (/** @type {string} */ name) => Boolean(deps[name]);
  const hasFile = (/** @type {RegExp} */ pattern) => files.some((file) => pattern.test(rel(file)));

  /** @type {Array<{ name: string, dependency: string, kind: string, defaultPort: number }>} */
  const candidates = [
    { name: "Next.js", dependency: "next", kind: "ssr", defaultPort: 3000 },
    { name: "Nuxt", dependency: "nuxt", kind: "ssr", defaultPort: 3000 },
    { name: "SvelteKit", dependency: "@sveltejs/kit", kind: "ssr", defaultPort: 5173 },
    { name: "Astro", dependency: "astro", kind: "static", defaultPort: 4321 },
    { name: "Remix", dependency: "@remix-run/react", kind: "ssr", defaultPort: 3000 },
    { name: "Vite + React", dependency: "vite", kind: "spa", defaultPort: 5173 },
    { name: "Create React App", dependency: "react-scripts", kind: "spa", defaultPort: 3000 },
    { name: "Vue CLI", dependency: "@vue/cli-service", kind: "spa", defaultPort: 8080 },
    { name: "Angular", dependency: "@angular/core", kind: "spa", defaultPort: 4200 },
    { name: "Solid", dependency: "solid-js", kind: "spa", defaultPort: 5173 },
    { name: "Eleventy", dependency: "@11ty/eleventy", kind: "static", defaultPort: 8080 },
  ];

  const match = candidates.find((candidate) => has(candidate.dependency));
  if (match) {
    return {
      name: match.name,
      version: deps[match.dependency] ?? null,
      kind: match.kind,
      defaultPort: match.defaultPort,
      usesReact: has("react"),
      usesVue: has("vue"),
      usesSvelte: has("svelte"),
    };
  }

  if (hasFile(/(^|\/)index\.html$/) || blocksFile(files, rel)) {
    return {
      name: "Static HTML",
      version: null,
      kind: "static",
      defaultPort: 8080,
      usesReact: false,
      usesVue: false,
      usesSvelte: false,
    };
  }

  return {
    name: pkgNameFallback(deps) ?? "Unknown",
    version: null,
    kind: "unknown",
    defaultPort: 3000,
    usesReact: has("react"),
    usesVue: has("vue"),
    usesSvelte: has("svelte"),
  };
}

/** @param {Record<string, string>} deps */
function pkgNameFallback(deps) {
  if (deps.react) return "React";
  if (deps.vue) return "Vue";
  if (deps.svelte) return "Svelte";
  return null;
}

/**
 * @param {string[]} files
 * @param {(file: string) => string} rel
 */
function blocksFile(files, rel) {
  return files.some((file) => /\.(html|astro|mdx?)$/.test(rel(file)));
}

/**
 * @param {Record<string, string>} deps
 * @param {string[]} sourceFiles
 */
function detectStyling(deps, sourceFiles) {
  const cssFiles = sourceFiles.filter((file) => /\.(css|scss|sass|less)$/.test(file));
  const has = (/** @type {string} */ name) => Boolean(deps[name]);
  const cssText = cssFiles
    .slice(0, 80)
    .map((file) => {
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

  return {
    tailwind: has("tailwindcss") || cssText.includes("@tailwind") || cssText.includes("@import \"tailwindcss\""),
    tailwindVersion: deps.tailwindcss ?? null,
    cssModules: sourceFiles.some((file) => /\.module\.(css|scss|sass|less)$/.test(file)),
    styledComponents: has("styled-components"),
    emotion: has("@emotion/react") || has("@emotion/styled"),
    sass: has("sass") || cssFiles.some((file) => /\.(scss|sass)$/.test(file)),
    vanillaExtract: has("@vanilla-extract/css"),
    cssInJsInline: /style=\{/.test(codeSample(sourceFiles)),
    cssFiles: cssFiles.length,
    customProperties: countMatches(cssText, /--[a-z0-9-]+\s*:/gi),
  };
}

/**
 * @param {Record<string, string>} deps
 * @param {string[]} sourceFiles
 */
function detectMotion(deps, sourceFiles) {
  const has = (/** @type {string} */ name) => Boolean(deps[name]);
  const sample = codeSample(sourceFiles);
  const cssText = sourceFiles
    .filter((file) => /\.(css|scss|sass|less)$/.test(file))
    .slice(0, 80)
    .map((file) => {
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

  return {
    framerMotion: has("framer-motion") || has("motion"),
    framerMotionVersion: deps["framer-motion"] ?? deps.motion ?? null,
    gsap: has("gsap"),
    reactSpring: has("@react-spring/web"),
    motionOne: has("@motionone/dom"),
    autoAnimate: has("@formkit/auto-animate"),
    viewTransitions: /view-transition|document\.startViewTransition/i.test(sample + cssText),
    transitions: countMatches(cssText, /\btransition(-property)?\s*:/gi),
    keyframes: countMatches(cssText, /@keyframes/gi),
    respectsReducedMotion: /prefers-reduced-motion/i.test(sample + cssText),
    options: /MotionConfig|useReducedMotion|matchMedia\(\s*["'`]\(prefers-reduced-motion/i.test(sample),
  };
}

/**
 * @param {string} cwd
 * @param {string[]} files
 * @param {(file: string) => string} rel
 * @param {any} pkg
 */
function detectTokens(cwd, files, rel, pkg) {
  /** @type {string[]} */
  const tokenFiles = [];
  for (const file of files) {
    const name = rel(file);
    if (
      /(^|\/)(tailwind\.config\.[cm]?[jt]s|theme\.[cm]?[jt]s|design-tokens?\.[a-z]+|tokens\.[a-z]+|variables?\.(css|scss)|[^/]*\.tokens\.(css|scss|json|ts|js))$/.test(
        name,
      ) ||
      /(^|\/)(styles|src\/styles|src\/theme)\/(tokens|variables|theme)\.[a-z]+$/.test(name)
    ) {
      tokenFiles.push(name);
    }
  }

  const cssFiles = files.filter((file) => /\.(css|scss|sass|less)$/.test(rel(file)));
  let customProperties = 0;
  /** @type {Record<string, string>} */
  const rootVariables = {};
  for (const file of cssFiles.slice(0, 200)) {
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const rootBlock = text.match(/:root\s*\{([\s\S]*?)\}/);
    if (rootBlock) {
      for (const match of rootBlock[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
        rootVariables[match[1]] = match[2].trim();
        customProperties += 1;
      }
    }
  }

  return {
    files: tokenFiles.slice(0, 40),
    customProperties,
    rootVariables,
    hasTokenFile: tokenFiles.length > 0,
    tailwindConfig: tokenFiles.find((file) => file.includes("tailwind.config")) ?? null,
    hasDesignTokensJson: Boolean(pkg?.designTokens),
  };
}

/**
 * @param {string} cwd
 * @param {string[]} files
 * @param {(file: string) => string} rel
 */
function detectRoutes(cwd, files, rel) {
  const dirs = ["app", "pages", "src/app", "src/pages", "src/routes", "routes", "src/views"];
  /** @type {string[]} */
  const found = [];
  /** @type {string[]} */
  const pages = [];
  for (const dir of dirs) {
    const full = path.join(cwd, dir);
    if (!exists(full)) continue;
    found.push(dir);
    for (const file of files) {
      const name = rel(file);
      if (name.startsWith(`${dir}/`) && /\.(tsx|jsx|vue|svelte|astro|html|md|mdx)$/.test(name)) {
        if (/(page|route|index|view|screen)/i.test(path.basename(name))) pages.push(name);
      }
    }
  }
  return { dirs: found, pages: [...new Set(pages)].slice(0, 60) };
}

/**
 * @param {string[]} codeFiles
 * @param {(file: string) => string} rel
 */
function detectComponents(codeFiles, rel) {
  const dirs = new Map();
  for (const file of codeFiles) {
    const name = rel(file);
    const match = name.match(/^(.*?\/)?([^/]+)\.(tsx|jsx|vue|svelte|astro)$/);
    if (!match) continue;
    const dir = match[1] ? match[1].replace(/\/$/, "") : ".";
    const base = match[2];
    if (!/^[A-Z]/.test(base)) continue;
    dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
  }
  const sorted = [...dirs.entries()].sort((a, b) => b[1] - a[1]);
  return {
    dirs: sorted.slice(0, 12).map(([dir]) => dir),
    count: sorted.reduce((total, [, count]) => total + count, 0),
  };
}

/**
 * @param {string} cwd
 */
function detectPackageManager(cwd) {
  if (exists(path.join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (exists(path.join(cwd, "yarn.lock"))) return "yarn";
  if (exists(path.join(cwd, "bun.lockb")) || exists(path.join(cwd, "bun.lock"))) return "bun";
  if (exists(path.join(cwd, "package-lock.json"))) return "npm";
  return "npm";
}

/**
 * @param {string | null} script
 */
function detectPort(script) {
  if (!script) return null;
  const flag = script.match(/(?:--port|-p)\s+(\d{2,5})/);
  if (flag) return Number(flag[1]);
  const env = script.match(/PORT=(\d{2,5})/);
  if (env) return Number(env[1]);
  return null;
}

/** @param {string[]} files */
function codeSample(files) {
  const sample = files.filter((file) => CODE_EXT.test(file)).slice(0, 60);
  let text = "";
  for (const file of sample) {
    try {
      text += fs.readFileSync(file, "utf8");
    } catch {
      /* ignore */
    }
    if (text.length > 400_000) break;
  }
  return text;
}

/**
 * @param {string} text
 * @param {RegExp} pattern
 */
function countMatches(text, pattern) {
  return (text.match(pattern) ?? []).length;
}

/**
 * Human summary for prompts and `ui-anything status`.
 * @param {Stack} stack
 */
export function describeStack(stack) {
  const lines = [];
  lines.push(`- Project: ${stack.packageName ?? "(unnamed)"} · package manager: ${stack.packageManager}`);
  lines.push(
    `- Framework: ${stack.framework.name}${stack.framework.version ? ` (${stack.framework.version})` : ""} · ${stack.framework.kind}`,
  );
  const styling = [
    stack.styling.tailwind ? "Tailwind" : null,
    stack.styling.cssModules ? "CSS Modules" : null,
    stack.styling.styledComponents ? "styled-components" : null,
    stack.styling.emotion ? "Emotion" : null,
    stack.styling.sass ? "Sass" : null,
    stack.styling.vanillaExtract ? "vanilla-extract" : null,
    stack.styling.cssInJsInline ? "inline styles" : null,
  ].filter(Boolean);
  lines.push(`- Styling: ${styling.length ? styling.join(", ") : "plain CSS"} · ${stack.counts.cssFiles} CSS files · ${stack.styling.customProperties} custom properties`);
  const motion = [
    stack.motion.framerMotion ? "Framer Motion" : null,
    stack.motion.gsap ? "GSAP" : null,
    stack.motion.reactSpring ? "react-spring" : null,
    stack.motion.motionOne ? "Motion One" : null,
    stack.motion.autoAnimate ? "AutoAnimate" : null,
  ].filter(Boolean);
  lines.push(
    `- Motion: ${motion.length ? motion.join(", ") : "CSS only"} · ${stack.motion.transitions} transitions · ${stack.motion.keyframes} keyframes · reduced-motion ${stack.motion.respectsReducedMotion ? "honored" : "MISSING"}`,
  );
  lines.push(`- Tokens: ${stack.tokens.files.length ? stack.tokens.files.join(", ") : "none detected"} (${stack.tokens.customProperties} vars)`);
  lines.push(`- Routes: ${stack.routes.dirs.join(", ") || "none"} (${stack.routes.pages.length} pages)`);
  lines.push(`- Components: ${stack.components.count} in ${stack.components.dirs.slice(0, 5).join(", ") || "—"}`);
  lines.push(`- Scripts: dev=${stack.commands.dev ?? "—"} build=${stack.commands.build ?? "—"} lint=${stack.commands.lint ?? "—"} typecheck=${stack.commands.typecheck ?? "—"}`);
  return lines.join("\n");
}
