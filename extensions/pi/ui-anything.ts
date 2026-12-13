/**
 * Pi extension for ui-anything.
 *
 * Deliberately thin: every capability is a subprocess call to the same CLI that
 * Claude Code, Codex and OpenCode use. One implementation, four harnesses.
 *
 * Tools:   ui_gate · ui_status · ui_run
 * Command: /ui-anything <request | gate | status | audit> [args]
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const HERE = path.dirname(fileURLToPath(import.meta.url));

interface Invocation {
  command: string;
  args: string[];
  shell: boolean;
}

/**
 * Locate this package's CLI:
 *   1. explicit override,
 *   2. an installed copy next to this extension (npm/pi package install),
 *   3. the user's global `ui-anything` on PATH.
 */
function resolveCli(): Invocation {
  const override = process.env.UI_ANYTHING_BIN;
  if (override && fs.existsSync(override)) {
    return { command: process.execPath, args: [override], shell: false };
  }

  const candidates = [
    path.resolve(HERE, "..", "bin", "ui-anything.mjs"),
    path.resolve(HERE, "..", "..", "bin", "ui-anything.mjs"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { command: process.execPath, args: [candidate], shell: false };
    }
  }

  return { command: "ui-anything", args: [], shell: process.platform === "win32" };
}

interface RunOutput {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(
  cliArgs: string[],
  options: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    timeoutMs?: number;
    onLine?: (line: string) => void;
  },
): Promise<RunOutput> {
  const cli = resolveCli();
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cli.command, [...cli.args, ...cliArgs], {
        cwd: options.cwd,
        env: { ...process.env, ...options.env, FORCE_COLOR: "0" },
        shell: cli.shell,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: String(error) });
      return;
    }

    let stdout = "";
    let stderr = "";
    let pending = "";
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };

    const timer = setTimeout(
      () => {
        try {
          if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
          else child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      },
      options.timeoutMs ?? 45 * 60_000,
    );

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    const emit = (chunk: string) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) options.onLine?.(line);
    };
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      emit(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      emit(chunk);
    });
    child.on("error", (error) => {
      stderr += `\n${error.message}`;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });
}

function tail(text: string, limit = 12_000): string {
  return text.length <= limit ? text : `…\n${text.slice(-limit)}`;
}

export default function uiAnythingExtension(pi: ExtensionAPI): void {
  const cwd = () => process.cwd();

  pi.registerTool({
    name: "ui_gate",
    label: "UI Gate",
    description:
      "Run the ui-anything gate on the current project: typecheck, lint, build, token scan, motion discipline, DOM/axe accessibility, console errors, and frame pacing. Returns PASS/FAIL/SKIP text with file:line findings. This is the definition of done for any UI change.",
    parameters: Type.Object({
      checks: Type.Optional(
        Type.Array(Type.String(), { description: "Subset of checks, e.g. [\"a11y\",\"tokens\"]" }),
      ),
      requireAll: Type.Optional(Type.Boolean({ description: "Treat skipped checks as failures" })),
      verbose: Type.Optional(Type.Boolean({ description: "Print every finding with snippets and fixes" })),
      url: Type.Optional(Type.String({ description: "Override the URL to audit" })),
    }),
    async execute(_toolCallId: string, params: any, signal: AbortSignal, onUpdate: any) {
      const args = ["gate"];
      if (params.checks?.length) args.push("--checks", params.checks.join(","));
      if (params.requireAll) args.push("--require-all");
      if (params.verbose) args.push("--verbose");
      if (params.url) args.push("--url", params.url);
      onUpdate?.({ content: [{ type: "text", text: `running ${args.join(" ")}…` }] });
      const result = await runCli(args, { cwd: cwd(), signal, timeoutMs: 20 * 60_000 });
      const text = tail([result.stdout, result.stderr].filter(Boolean).join("\n"), 20_000);
      return {
        content: [{ type: "text", text: text || "gate produced no output" }],
        details: { exitCode: result.code },
        isError: result.code !== 0,
      };
    },
  });

  pi.registerTool({
    name: "ui_status",
    label: "UI Status",
    description:
      "Report the ui-anything state: request, loop phase, task queue, last gate score and baseline delta. Read-only.",
    parameters: Type.Object({}),
    async execute() {
      const result = await runCli(["status", "--json"], { cwd: cwd(), timeoutMs: 60_000 });
      let text = result.stdout.trim();
      try {
        const status = JSON.parse(text);
        const lines = [];
        lines.push(`initialized: ${status.initialized}`);
        lines.push(`phase: ${status.phase}${status.currentTask ? ` · task ${status.currentTask}` : ""}`);
        lines.push(`request: ${status.request || "(none)"}`);
        if (status.plan) {
          lines.push(
            `queue: ${status.plan.total} total · ${status.plan.done} done · ${status.plan.failed} failed · ${status.plan.pending} pending`,
          );
        }
        if (status.gate) lines.push(`gate: ${status.gate.passed ? "PASS" : "FAIL"} · score ${status.gate.score}/100`);
        if (status.improved) lines.push(`delta: ${status.improved.score} → ${status.audit?.score} (${status.improved.delta})`);
        for (const task of status.tasks ?? []) lines.push(`- [${task.status}] ${task.id} ${task.title}`);
        text = lines.join("\n");
      } catch {
        /* keep raw output */
      }
      return { content: [{ type: "text", text: text || "no .ui/ yet — run ui_gate or the /ui-anything command" }], details: {} };
    },
  });

  pi.registerTool({
    name: "ui_run",
    label: "UI Run",
    description:
      "Run the full ui-anything loop: Scout (map) → Auditor (measure) → Planner (atomic tasks) → implement each task with retries → final audit → .ui/report.md. Long-running; use for requests like 'make the dashboard feel premium'.",
    parameters: Type.Object({
      request: Type.String({ description: "What to improve, in the user's words" }),
      maxTasks: Type.Optional(Type.Number({ description: "Stop after n tasks" })),
      fast: Type.Optional(Type.Boolean({ description: "Cheap gate subset between attempts" })),
      commit: Type.Optional(Type.Boolean({ description: "Commit after each passing task" })),
      resume: Type.Optional(Type.Boolean({ description: "Resume an existing plan" })),
    }),
    async execute(_toolCallId: string, params: any, signal: AbortSignal, onUpdate: any) {
      const args = ["run", "--yes"];
      if (params.maxTasks) args.push("--max-tasks", String(params.maxTasks));
      if (params.fast) args.push("--fast");
      if (params.commit) args.push("--commit");
      if (params.resume) args.push("--resume");

      let lastLine = "";
      const result = await runCli(args, {
        cwd: cwd(),
        env: { UI_ANYTHING_REQUEST: params.request },
        signal,
        timeoutMs: 90 * 60_000,
        onLine: (line) => {
          lastLine = line.slice(0, 120);
          onUpdate?.({ content: [{ type: "text", text: `ui-anything: ${lastLine}` }] });
        },
      });
      const text = tail([result.stdout, result.stderr].filter(Boolean).join("\n"), 24_000);
      return {
        content: [{ type: "text", text: text || `ui-anything finished with exit code ${result.code}` }],
        details: { exitCode: result.code },
        isError: result.code !== 0,
      };
    },
  });

  pi.registerCommand("ui-anything", {
    description: "Run the ui-anything UI upgrade loop (gate · status · audit · run)",
    handler: async (args: string, ctx: any) => {
      const input = args.trim();
      if (input === "" || input === "help") {
        ctx.ui.notify(
          [
            "/ui-anything <request>   run the loop",
            "/ui-anything gate        measure only",
            "/ui-anything status      queue + last score",
            "/ui-anything audit       rewrite .ui/audit.json",
          ].join("\n"),
          "info",
        );
        return;
      }

      const [head, ...rest] = input.split(/\s+/);
      const known = new Set(["gate", "status", "audit", "plan", "doctor", "setup", "explain", "init", "report"]);
      const cliArgs = known.has(head) ? [head, ...rest] : ["run", "--yes"];
      const env = known.has(head) ? {} : { UI_ANYTHING_REQUEST: input };

      ctx.ui.setStatus("ui-anything", `${head} running…`);
      const result = await runCli(cliArgs, {
        cwd: process.cwd(),
        env,
        signal: ctx.signal,
        timeoutMs: 90 * 60_000,
        onLine: (line) => ctx.ui.setStatus("ui-anything", line.slice(0, 100)),
      });
      ctx.ui.setStatus("ui-anything", "");

      const text = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
      ctx.ui.notify(text ? tail(text, 4000) : `done (exit ${result.code})`, result.code === 0 ? "info" : "error");
    },
  });
}
