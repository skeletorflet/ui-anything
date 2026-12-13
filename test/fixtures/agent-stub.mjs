/**
 * Deterministic stand-in for a model, used by the loop integration test.
 *
 * It receives the exact prompt the CLI would send and performs the file writes a
 * competent agent would perform. This proves the orchestration (phases,
 * validation, retries, gate feedback, report) without spending tokens.
 *
 * Env: UI_ANYTHING_TEST_GOOD -> path to the clean fixture.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const prompt = fs.readFileSync(0, "utf8");
const cwd = process.cwd();
const roleMatch = prompt.match(/- Role: `(ui-[a-z-]+)`/);
const role = roleMatch?.[1] ?? "unknown";

function write(relative, content) {
  const file = path.join(cwd, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function read(relative) {
  return fs.readFileSync(path.join(cwd, relative), "utf8");
}

if (role === "ui-scout") {
  write(
    ".ui/context.md",
    [
      "# Context",
      "",
      "## Stack",
      "- Static HTML, npm, plain CSS.",
      "- Tokens: `tokens.css` (`:root` variables).",
      "",
      "## Entry points",
      "- `/index.html` — the only route.",
      "- `/style.css` — component styles.",
      "- `/tokens.css` — palette and spacing.",
      "",
      "## Design tokens (current state)",
      "`tokens.css` defines `--color-*` but `style.css` bypasses them with literal values.",
      "",
      "## Components inventory",
      "- `hero`, `panel`, `muted` classes; one button, one input, one image.",
      "",
      "## Screens and routes",
      "- `/` — marketing placeholder.",
      "",
      "## Motion",
      "CSS transitions only; `prefers-reduced-motion` MISSING.",
      "",
      "## Risks and constraints",
      "Hardcoded shadow color, layout transition on `.hero`, unlabeled controls.",
    ].join("\n"),
  );
}

if (role === "ui-auditor") {
  const audit = JSON.parse(read(".ui/audit.json"));
  audit.summary = "Measured skeleton accepted; issues prioritized by the stub agent.";
  audit.issues = [
    {
      id: "A1",
      severity: "critical",
      dimension: "accessibility",
      title: "Controls without accessible names",
      evidence: "index.html button + input; axe:button-name and axe:label",
      impact: "Screen reader users cannot operate the page.",
      fix: "Add aria-label to the icon button and a <label for> to the input.",
      gate: "a11y",
    },
    {
      id: "A2",
      severity: "high",
      dimension: "tokens",
      title: "Shadow color hardcoded",
      evidence: "style.css:10",
      impact: "Palette changes will not propagate.",
      fix: "Replace with a --shadow-sm token.",
      gate: "tokens",
    },
  ];
  write(".ui/audit.json", `${JSON.stringify(audit, null, 2)}\n`);
}

if (role === "ui-planner") {
  write(
    ".ui/plan.md",
    [
      "# UI Plan",
      "",
      "- Request: align the page with the design system and the gate",
      "- Baseline: `.ui/baseline.json`",
      "",
      "## Tasks",
      "",
      "- [ ] T1 — Align markup and motion with the token system",
      "  - owner: implementer",
      "  - depends: —",
      "  - files: index.html, style.css, tokens.css, .ui/tokens.json",
      "  - done: tokens, motion, dom, a11y and console checks all pass",
      "  - gate: tokens,motion,dom,a11y,console",
      "  - retries: 2",
      "",
      "## Decisions",
      "",
      "- Reuse the cleaned fixture markup instead of inventing new components.",
      "",
    ].join("\n"),
  );
}

if (role === "ui-implementer" || role === "ui-design-system" || role === "ui-ux" || role === "ui-motion") {
  const good = process.env.UI_ANYTHING_TEST_GOOD;
  if (!good) throw new Error("UI_ANYTHING_TEST_GOOD is not set");
  for (const file of ["index.html", "style.css", "tokens.css"]) {
    fs.copyFileSync(path.join(good, file), path.join(cwd, file));
  }
  write(
    ".ui/tokens.json",
    `${JSON.stringify(
      {
        version: 1,
        generatedAt: new Date().toISOString(),
        strategy: "css-variables",
        color: {
          "--color-bg": "#ffffff",
          "--color-surface": "#f5f5f5",
          "--color-text": "#1a1a1a",
          "--color-text-muted": "#565656",
          "--color-accent": "#4b32c3",
        },
        space: { "--space-2": "8px", "--space-4": "16px", "--space-12": "48px" },
        radius: { "--radius-md": "8px" },
        shadow: { "--shadow-sm": "0 1px 2px rgba(26,26,26,0.12)" },
        typography: { fontSize: { body: "16px", small: "14px" } },
        motion: { duration: { base: "200ms" }, easing: { out: "cubic-bezier(0.2,0.8,0.2,1)" } },
      },
      null,
      2,
    )}\n`,
  );
}

process.stdout.write(`STUB ${role} done\n`);
