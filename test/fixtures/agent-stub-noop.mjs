/**
 * Stand-in agent that plans a task and then does nothing.
 * Used to prove the retry budget, the gate feedback loop and the failure path.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const prompt = fs.readFileSync(0, "utf8");
const role = prompt.match(/- Role: `(ui-[a-z-]+)`/)?.[1] ?? "unknown";
const cwd = process.cwd();

const write = (relative, content) => {
  fs.mkdirSync(path.dirname(path.join(cwd, relative)), { recursive: true });
  fs.writeFileSync(path.join(cwd, relative), content);
};

if (role === "ui-scout") {
  write(".ui/context.md", `# Context\n\n## Stack\n- fixture\n\n${"filler ".repeat(20)}\n`);
}

if (role === "ui-planner") {
  write(
    ".ui/plan.md",
    [
      "# UI Plan",
      "",
      "- Request: do nothing useful",
      "",
      "## Tasks",
      "",
      "- [ ] T1 — Impossible task that never changes code",
      "  - owner: implementer",
      "  - depends: —",
      "  - done: motion check passes",
      "  - gate: motion",
      "  - retries: 2",
      "",
      "## Decisions",
      "",
    ].join("\n"),
  );
}

if (role === "ui-auditor") {
  // Leave the deterministic skeleton in place.
}

process.stdout.write(`STUB-NOOP ${role}\n`);
