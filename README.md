# ui-anything

[![CI](https://github.com/skeletorflet/ui-anything/actions/workflows/ci.yml/badge.svg)](https://github.com/skeletorflet/ui-anything/actions/workflows/ci.yml)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20.11-339933.svg)](package.json)

**A measurable UI/UX upgrade loop for coding agents.**
Scout the stack → audit with numbers → plan atomic tasks → implement one at a time → gate every change → report the before/after.

Works with **Pi**, **Claude Code**, **OpenCode**, and **Codex**, because the agents never talk to each other: they read and write files in `.ui/`.

```bash
npm i -g ui-anything     # from the registry (or `npm link` from a checkout)
ui-anything setup
ui-anything gate                     # what does this UI actually measure?
ui-anything run "make it feel premium" --yes
```

---

## The problem this solves

You ask a coding agent to "make the dashboard look premium". It changes 40 files,
declares victory, and you cannot tell whether it got better or just different.

Models can't reliably see rendered output. A review that says *"the spacing feels
off"* is a coin flip. So this project removes opinion from the loop:

- **The gate is the judge.** tsc, lint, build, axe-core, contrast math, DOM
  structure, console errors, frame pacing under scroll, hardcoded-color scans,
  animated-property checks. All text. All numbers. All `file:line`.
- **The plan is the scheduler.** Work is a queue of atomic tasks with a
  machine-checkable definition of done, not a chat that ends when context runs out.
- **The files are the memory.** A run can be interrupted, resumed, or continued by
  a different harness without losing a single decision.

```
Scout → Auditor → Planner → ┌─ Implementer → Gate ─┐* → final Auditor → report
                             └──── retry (≤3) ──────┘
```

---

## Install

```bash
# published package
npm i -g ui-anything

# or from a checkout — `npm link` keeps the global command on the current code,
# which also lets the gate reuse the repo's playwright/axe-core
git clone https://github.com/skeletorflet/ui-anything
cd ui-anything && npm install && npm link

ui-anything setup                  # auto-detects installed harnesses, user scope
ui-anything setup --scope project   # or vendor it into this repo for the team
ui-anything doctor                 # what is available on this machine?
```

`setup` installs, per harness:

| Harness | Skill | Agents | Commands |
| --- | --- | --- | --- |
| **Pi** | `~/.pi/agent/skills/ui-anything` | `~/.pi/agent/agents/ui-*.md` | `/ui`, `/ui-audit`, `/ui-fix`, `/ui-status` + `/ui-anything` |
| **Claude Code** | `~/.claude/skills/ui-anything` | `~/.claude/agents/ui-*.md` | `~/.claude/commands/ui*.md` |
| **OpenCode** | `~/.config/opencode/skill/ui-anything` | `~/.config/opencode/agent/ui-*.md` | `~/.config/opencode/command/ui*.md` |
| **Codex** | `~/.codex/skills/ui-anything` | `~/.codex/agents/ui-*.md` (prompt packs) | `~/.codex/prompts/ui*.md` |

It also appends a managed block to `AGENTS.md` / `CLAUDE.md` so the harness knows
the rules before it touches a component. Everything is recorded in a manifest;
`ui-anything setup --uninstall` removes exactly what it added.

<details>
<summary>Install as a Pi package instead</summary>

```bash
pi install npm:ui-anything
```

The package ships a Pi extension (`ui_gate`, `ui_status`, `ui_run` tools plus the
`/ui-anything` command), the skill, the agent roles, and the prompt templates.

</details>

---

## The gate

`ui-anything gate` is the only thing allowed to say "done". It boots your app,
measures it, prints text, writes `.ui/gate/last.json`, and exits non-zero when the
project is not actually better.

| Check | What it proves | Fails when |
| --- | --- | --- |
| `typecheck` | the code still compiles | `tsc --noEmit` (or your script) errors |
| `lint` | house style holds | eslint/biome reports errors |
| `build` | the app still ships | production build fails |
| `tokens` | values live in the system | literal `#hex`/`rgb()`/`bg-[#fff]` outside token files; text/bg token pairs under 4.5:1 |
| `motion` | motion stays composited | animating `width/height/top/left/margin`; `transition: all`; no `prefers-reduced-motion` |
| `dom` | structure is sane | multiple `h1`, heading jumps, `img` without `alt`, unlabeled controls, duplicate ids, horizontal overflow, text < 12px |
| `a11y` | axe-core agrees | any `critical`/`serious` WCAG 2.2 AA violation |
| `console` | the page runs clean | runtime errors or uncaught exceptions |
| `fps` | scrolling is smooth | p95 frame time > 26 ms or long tasks during scroll |
| `lighthouse` | scores hold (opt-in) | performance/a11y/best-practices/SEO below thresholds |

```text
gate · 9 checks · 6.1s · profile standard
PASS typecheck   1.2s  `npm run typecheck` clean
FAIL tokens      0.1s  12 hardcoded colors across 4 file(s) · 2 contrast pair(s) below 4.5:1
     ✗ src/app/globals.css:12 Hardcoded color #ff5500 — use a token (var(--…) / theme value)
     ✗ Token contrast --text-muted on --bg is 2.85:1 (needs 4.5:1)
FAIL a11y        0.9s  4 blocking axe violation(s)
     ✗ / critical · Buttons must have discernible text · button.icon-only
SKIP lighthouse  0ms   disabled
RESULT FAIL · score 25/100 · 7 ran · 5 failed: tokens, motion, dom, a11y, console · 2 skipped
```

No screenshots. No "looks better". If a model can fix it, the message says where.

`SKIP` is never silent: it names the missing prerequisite and the exact command to
enable it. `--require-all` turns every skip into a failure for CI.

---

## The loop

```bash
ui-anything init --url http://localhost:3000      # detect stack, write .ui/project.json
ui-anything run "audit and fix accessibility" --yes
```

| Phase | Agent | Writes | What it decides |
| --- | --- | --- | --- |
| Scout | `ui-scout` | `.ui/context.md` | stack, tokens, components, routes, risks — every claim with a path |
| Auditor | `ui-auditor` | `.ui/audit.json` | measured issues, severity, evidence (`file:line`, axe rule) |
| Planner | `ui-planner` | `.ui/plan.md` | 5–15 atomic tasks, dependency-ordered, each with a gate-checkable "done" |
| Design system | `ui-design-system` | `.ui/tokens.json` + primitives | palette, type scale, spacing, radii, shadows |
| UX | `ui-ux` | components/pages | states, feedback, microcopy, responsive |
| Motion | `ui-motion` | transitions | composited-only, interruptible, reduced-motion aware |
| Implementer | `ui-implementer` | code for exactly one task | the smallest correct diff |
| Gate | CLI (+ `ui-gate` triage) | `.ui/gate/last.json` | pass/fail, exact findings, retry budget |

Read-only roles run with reduced tools (`--tools` in Pi, `--permission-mode plan`
in Claude Code, `--sandbox read-only` in Codex). The implementer gets the previous
gate failure verbatim on retry, up to `retries:` attempts.

The run ends when the queue is `done` **and** the gate passes — not when the agent
gets tired. Interrupted? `ui-anything run --resume`.

---

## The blackboard (`.ui/`)

| File | Purpose |
| --- | --- |
| `project.json` | stack + gate configuration. The only place to change thresholds. |
| `context.md` | the map (Scout). |
| `audit.json` | score, dimensions, metrics, prioritized issues. |
| `baseline.json` | measurements before the run. Written once, never touched again. |
| `plan.md` | the queue: `- [ ] T1 — …` with `owner`, `depends`, `files`, `done`, `gate`, `retries`. |
| `log.md` | append-only history of every phase, attempt and failure. |
| `decisions.md` | choices future agents must not re-litigate. |
| `gate/last.json` | machine-readable gate artifact. |
| `report.md` | before/after scorecard for humans. |

Because the state is on disk, a Pi session, a Claude Code session and a CI job can
all work on the same plan. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Commands

| Command | Purpose |
| --- | --- |
| `setup` | install skill/agents/commands into detected harnesses (`--uninstall`, `--dry-run`) |
| `init` | detect stack → `.ui/` (`--url`, `--serve`, `--request`) |
| `doctor` | node, git, harnesses, playwright, axe, lighthouse, project state |
| `gate` | run checks (`--checks a11y,tokens`, `--json`, `--verbose`, `--require-all`, `--lighthouse`) |
| `audit` | gate + write `audit.json` (+ optional agent enrichment) |
| `run "<request>"` | the full loop (`--max-tasks`, `--fast`, `--commit`, `--resume`, `--time-budget`) |
| `task [--id T1]` | implement one task from the queue, then stop |
| `explain` | read-only triage of the last failure |
| `status [--json]` | queue, phase, score, baseline delta |
| `plan` | print the queue |
| `agents [list\|show]` | the eight role prompts |
| `log "<decision>"` | append to `decisions.md` and `log.md` |

Global flags: `--yes`, `--agent-runner pi|claude|codex|opencode|generic|print`,
`--model`, `--stream`, `--unsafe` (skip harness permission prompts — sandboxes only).

Environment: `UI_ANYTHING_AGENT_RUNNER`, `UI_ANYTHING_AGENT_CMD`,
`UI_ANYTHING_BIN`, `UI_ANYTHING_YES`, `NO_COLOR`.

---

## Use it on another app to get the maximum out of it

This is the playbook that produces the largest, most defensible improvements.

**1. Measure before you touch anything.**

```bash
cd path/to/your-app
ui-anything init
ui-anything gate --verbose            # read every finding, not just the summary
ui-anything gate --update-baseline    # locks today's numbers as the baseline
```

Install the browser tooling in the *target* project so nothing is skipped:

```bash
npm i -D playwright axe-core lighthouse && npx playwright install chromium
ui-anything doctor                    # every line should be ✓
```

**2. Make the gate strict, once.**

Edit `.ui/project.json`:

```json
{
  "gate": {
    "url": "http://localhost:3000",
    "serve": "npm run --silent dev",
    "requireAll": true,
    "axe": { "maxViolations": 0, "impacts": ["critical", "serious", "moderate"] },
    "tokens": { "strict": true, "maxHardcodedColors": 0 },
    "motion": { "maxFindings": 0, "requireReducedMotion": true, "forbidLayoutAnimations": true },
    "fps": { "p95FrameMs": 20, "maxLongTasks": 0 },
    "dom": { "maxImagesWithoutAlt": 0, "maxUnlabeledControls": 0, "maxDuplicateIds": 0, "requireMain": true, "requireLang": true }
  }
}
```

Start loose if the codebase is old (`maxHardcodedColors: 200`), then ratchet down
after each run. A threshold that never gets tightened is a threshold that lies.

**3. Write a request that describes an outcome, not a style.**

- ✅ `"make the dashboard hierarchy obvious and usable on a phone; zero axe violations"`
- ✅ `"replace ad-hoc colors with a token system and apply it everywhere"`
- ✅ `"make the pricing table readable and stop the scroll jank"`
- ❌ `"make it pop"` (the gate cannot measure pop, so the planner will invent tasks)

**4. Run with commits on, then review the queue, not the diff.**

```bash
git checkout -b ui-upgrade
ui-anything run "<your request>" --yes --commit --max-tasks 6
git log --oneline           # one commit per passing task, gate-verified
```

Each commit is a task that passed the gate. If you disagree with a task, you are
reviewing a small diff with a measurable claim attached — not a 40-file rewrite.

**5. Iterate on the failures, one check at a time.**

```bash
ui-anything explain                  # triage with exact fixes
ui-anything gate --checks a11y       # re-measure only what you touched
```

Cheapest → most expensive: `typecheck`, `tokens`, `motion`, `dom`, `a11y`,
`console`, `fps`, `build`, `lighthouse`. Never re-run the whole gate to debug one
rule.

**6. Prove the improvement.**

```bash
cat .ui/report.md
```

| Metric | Before | After | Δ |
| --- | ---: | ---: | ---: |
| Gate score | 32 | 96 | +200% ✅ |
| axe violations | 14 | 0 | −100% ✅ |
| hardcoded colors | 87 | 0 | −100% ✅ |
| font families | 5 | 2 | −60% ✅ |
| p95 frame (ms) | 41 | 17 | −59% ✅ |

That table is the deliverable. Everything else is a detail.

**7. Keep it honest in CI.**

```yaml
- run: npx playwright install --with-deps chromium
- run: ui-anything gate --require-all
```

A PR that lowers the score fails. A PR that raises it can be reviewed by its
numbers.

---

## What this will not do

- **It will not design for you.** It gives a model a disciplined, measurable
  process. A bad plan produces a mediocre UI, faster and with better evidence.
- **It will not see your app.** Everything visual is inferred from computed styles,
  DOM structure and axe. Art direction is still your job (or a screenshot tool's).
- **It will not fix legacy debt in one run.** It plans 5–15 tasks per run. Run it
  again: the baseline stays, the queue is rebuilt from the new audit.
- **It will not run without a harness** for `run`. The gate works standalone; the
  loop needs Pi, Claude Code, Codex or OpenCode (or `--agent-runner print` to emit
  prompts for any other agent).

---

## Development

```bash
git clone https://github.com/skeletorflet/ui-anything
cd ui-anything
npm install
npm test                      # 70 tests, including a real Playwright + axe run
node bin/ui-anything.mjs gate --checks tokens    # gate the fixtures
```

Layout:

```
bin/           executable wrapper
src/           cli, loop, protocol, plan, audit, setup, detect
src/gate/      color, tokens, motion, scripts, browser, lighthouse, serve
agents/        8 canonical role prompts (the actual product)
skills/        the skill installed into harnesses
prompts/       /ui, /ui-audit, /ui-fix, /ui-status
extensions/pi/ Pi extension (tools + /ui-anything)
test/          unit tests + fixtures (broken and clean)
```

Docs: [architecture](docs/ARCHITECTURE.md) · [harnesses](docs/HARNESSES.md) ·
[usage playbooks](docs/USAGE.md) · [gate reference](skills/ui-anything/references/gate.md) ·
[protocol](skills/ui-anything/references/protocol.md).

---

## Español

Herramienta para que un agente de código mejore una UI **con pruebas**, no con
adjetivos: mapea el stack, audita con números (tokens, axe-core, contraste, FPS,
CLS/DOM), arma un plan de tareas atómicas, implementa una por vez y **no da nada
por terminado hasta que el gate pasa**.

```bash
npm i -g ui-anything && ui-anything setup
cd mi-app && ui-anything init --url http://localhost:3000
ui-anything gate --verbose          # medir antes de tocar nada
ui-anything gate --update-baseline
ui-anything run "mejorá la jerarquía y la accesibilidad del dashboard" --yes --commit
cat .ui/report.md                   # antes/después, en números
```

Funciona igual en Pi, Claude Code, OpenCode y Codex. Los agentes no hablan entre
sí: leen y escriben archivos en `.ui/`. Ver la guía paso a paso más arriba
(“Use it on another app to get the maximum out of it”).

---

MIT © [skeletorflet](https://github.com/skeletorflet)
