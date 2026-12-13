# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.1.0 — 2026-12-13

First public release.

### Added

- **CLI** (`ui-anything`) with `setup`, `init`, `doctor`, `gate`, `audit`, `run`,
  `task`, `explain`, `status`, `plan`, `agents`, `log`.
- **Deterministic gate** with ten checks: `typecheck`, `lint`, `build`, `tokens`,
  `motion`, `dom`, `a11y` (axe-core), `console`, `fps` (long tasks + frame
  pacing), and opt-in `lighthouse`. Every check prints text and `file:line`
  findings, and writes `.ui/gate/last.json`.
- **Eight agent roles** shipped as canonical Markdown prompts: scout, auditor,
  planner, design-system, ux, motion, implementer, gate.
- **`.ui/` protocol**: `project.json`, `context.md`, `audit.json`,
  `baseline.json`, `plan.md`, `log.md`, `decisions.md`, `gate/last.json`,
  `report.md`.
- **Loop** with per-task retries, verbatim gate feedback on retry, per-task
  commits, `--resume`, `--time-budget`, `--max-tasks`, `--fast`.
- **Harness adapters** for Pi, Claude Code, Codex and OpenCode. Prompts travel on
  stdin; read-only roles run with reduced permissions per harness. `print`
  runner emits prompts for any other agent.
- **Installer** for all four harnesses with manifest-based uninstall and managed
  blocks in `AGENTS.md` / `CLAUDE.md`.
- **Pi extension** registering `ui_gate`, `ui_status`, `ui_run` tools and the
  `/ui-anything` command.
- **Skill** (`skills/ui-anything`) with `references/gate.md` and
  `references/protocol.md`, plus `/ui`, `/ui-audit`, `/ui-fix`, `/ui-status`
  prompt templates.
- **Color math** module (hex/rgb/hsl parsing, compositing, WCAG contrast).
- **Tests**: 65 tests including real Playwright + axe runs against a broken
  fixture and a clean fixture.
- **Docs**: architecture, harness setup, usage playbooks, gate reference.

### Design decisions

- Zero runtime dependencies. Playwright, axe-core and Lighthouse are resolved
  from the target project at gate time, and a missing tool produces a loud `SKIP`
  with the install command — never a silent pass.
- Model output cannot corrupt the audit: a schema-validated skeleton is written
  before the Auditor runs, and invalid JSON is discarded.
- The gate never inspects screenshots. If a claim cannot be expressed as a number
  or a `file:line`, it is not a result.
