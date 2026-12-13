/**
 * Boot the app for the browser checks, then guarantee it is gone.
 *
 * On Windows a dev server is a tree of processes (`cmd → node → esbuild`), so
 * cleanup goes through `taskkill /T`. A leaked server would make the next run
 * audit a stale build — exactly the class of bug a gate exists to prevent.
 */

import http from "node:http";
import https from "node:https";
import { spawn } from "node:child_process";
import { killTree, tail } from "../util.mjs";

/**
 * Probe a URL with a raw HTTP request.
 *
 * `fetch` is deliberately avoided: undici refuses a list of "bad ports" (4190,
 * 6000, 6665…) that dev servers legitimately use, and it can pick up proxy
 * configuration. A plain socket request asks the only question the gate cares
 * about — is something answering?
 *
 * @param {string} url
 * @param {number} [timeoutMs]
 */
export async function isReachable(url, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (error) {
      resolve({ reachable: false, error: `invalid URL: ${/** @type {Error} */ (error).message}` });
      return;
    }
    const client = parsed.protocol === "https:" ? https : http;
    const request = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}` || "/",
        method: "GET",
        timeout: timeoutMs,
        headers: { "user-agent": "ui-anything-gate", accept: "*/*" },
      },
      (response) => {
        response.resume();
        resolve({ reachable: true, status: response.statusCode ?? 0 });
      },
    );
    request.on("timeout", () => {
      request.destroy(new Error(`timeout after ${timeoutMs}ms`));
    });
    request.on("error", (error) => {
      resolve({ reachable: false, error: error.message });
    });
    request.end();
  });
}

/**
 * @param {string} command
 * @param {string} cwd
 */
function devCommandFor(command, cwd) {
  return command;
}

/**
 * Wait for a child process to actually exit, or give up after a timeout.
 * @param {import("node:child_process").ChildProcess} child
 * @param {number} timeoutMs
 */
function waitForExit(child, timeoutMs) {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    child.once("exit", () => {
      // `close` follows once stdio is drained; exit is enough of a signal here.
      setTimeout(() => {
        clearTimeout(timer);
        resolve();
      }, 150);
    });
  });
}

/**
 * Run `fn(url)` with a live server. If a server is already answering at the
 * configured URL it is reused and left alone.
 *
 * @template T
 * @param {{ cwd: string, gate: any, project: any, log?: (line: string) => void }} options
 * @param {(url: string) => Promise<T>} fn
 * @returns {Promise<{ result: T | null, url: string | null, reason?: string, hint?: string, output?: string, reused: boolean }>}
 */
export async function withServer(options, fn) {
  const { cwd, gate, project } = options;
  const configuredUrl = gate.url ?? project?.stack?.devUrl ?? null;
  const log = options.log ?? (() => {});

  if (configuredUrl) {
    const probe = await isReachable(configuredUrl);
    if (probe.reachable) {
      log(`using running server at ${configuredUrl}`);
      const result = await fn(configuredUrl);
      return { result, url: configuredUrl, reused: true };
    }
  }

  const command = gate.serve ?? project?.stack?.commands?.serve ?? null;

  if (!command) {
    return {
      result: null,
      url: null,
      reused: false,
      reason: configuredUrl ? `nothing is listening on ${configuredUrl}` : "no dev server command and no URL",
      hint: configuredUrl
        ? `Start the app (${project?.stack?.commands?.dev ?? "npm run dev"}) or set gate.serve in .ui/project.json.`
        : "Set gate.url and/or gate.serve in .ui/project.json, or pass --url.",
    };
  }

  const timeoutMs = gate.serveTimeoutMs ?? 120_000;
  log(`starting: ${devCommandFor(command, cwd)}`);

  /** @type {import("node:child_process").ChildProcess} */
  let child;
  let output = "";
  try {
    child = spawn(
      process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh",
      process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command],
      {
        cwd,
        env: { ...process.env, FORCE_COLOR: "0", BROWSER: "none", CI: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      },
    );
  } catch (error) {
    return {
      result: null,
      url: null,
      reused: false,
      reason: `could not start dev server: ${/** @type {Error} */ (error).message}`,
      hint: `command: ${command}`,
    };
  }

  const onChunk = (/** @type {Buffer} */ chunk) => {
    output += chunk.toString("utf8");
    if (output.length > 40_000) output = output.slice(-20_000);
  };
  child.stdout?.on("data", onChunk);
  child.stderr?.on("data", onChunk);

  const cleanup = async () => {
    killTree(child);
    if (process.platform !== "win32" && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* ignore */
      }
    }
    // Windows releases the process working directory a moment after the kill;
    // returning before that makes the caller's temp-dir cleanup fail with EBUSY.
    await waitForExit(child, 5000);
  };

  try {
    // Only two sources of truth: the configured URL, and URLs the child process
    // actually printed. Never a list of "common ports" — on a developer machine
    // 3000/5173 are frequently another app, and auditing the wrong app produces
    // confident, wrong numbers.
    const discovered = new Set();
    if (configuredUrl) discovered.add(configuredUrl);

    const deadline = Date.now() + timeoutMs;
    /** @type {string | null} */
    let liveUrl = null;
    while (Date.now() < deadline) {
      for (const match of output.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{2,5})/g)) {
        discovered.add(match[0].replace("127.0.0.1", "localhost"));
      }
      for (const candidate of discovered) {
        const probe = await isReachable(candidate, 1200);
        if (probe.reachable) {
          liveUrl = candidate;
          break;
        }
      }
      if (liveUrl) break;
      if (child.exitCode != null) break;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    if (!liveUrl) {
      const seen = [...discovered];
      return {
        result: null,
        url: null,
        reused: false,
        reason:
          child.exitCode != null
            ? `dev server exited with code ${child.exitCode} before answering`
            : `dev server did not answer at ${seen.join(", ") || "(no URL)"} within ${Math.round(timeoutMs / 1000)}s`,
        hint:
          seen.length === 0
            ? `command: ${command} — the server printed no URL. Set gate.url in .ui/project.json.`
            : `command: ${command} — set gate.url in .ui/project.json to the exact URL this server serves.`,
        output: tail(output, 4000),
      };
    }

    log(`server ready at ${liveUrl}`);
    const result = await fn(liveUrl);
    return { result, url: liveUrl, reused: false, output: tail(output, 4000) };
  } finally {
    await cleanup();
    // Give the OS a beat to release the port before the next check reuses it.
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
