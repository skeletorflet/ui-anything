---
name: ui-anything
description: Run a measurable UI/UX upgrade loop on a frontend project — map the stack, audit with a deterministic gate (typecheck, tokens, motion, axe, FPS), plan atomic tasks, implement one at a time with retries, and report before/after numbers. Use when asked to improve, redesign, polish, or audit a UI, fix accessibility, set up design tokens, fix motion performance, or "make this look premium".
license: MIT
---

# ui-anything

A harness-agnostic UI upgrade loop. The architecture is deliberately boring:

```
Scout → Auditor → Planner → [ Implementer → Gate → retry ]* → final Auditor → report
```

Agents never talk to each other. They read and write files in `.ui/`, which is
why the loop survives context resets and works the same in Pi, Claude Code,
Codex and OpenCode.

## When to use it

- The user asks to improve / redesign / polish a UI, or says it "looks cheap".
- The user asks for accessibility, design tokens, motion, or responsive fixes.
- The user wants proof of improvement rather than a claim of improvement.

Do **not** use it for backend work, refactors without a visual surface, or when
the project has no runnable frontend.

## Quick start

```bash
ui-anything init                      # detect stack, create .ui/, write project.json
ui-anything gate                      # measure the current state (no model calls)
ui-anything run "make the dashboard feel premium" --yes
ui-anything status                    # queue + last gate score
ui-anything explain                   # triage the last gate failure
```

`ui-anything setup` installs this skill, the eight agent roles, and the slash
commands into the harnesses found on the machine.

## The protocol (`.ui/`)

| File | Written by | Purpose |
| --- | --- | --- |
| `project.json` | CLI | stack, scripts, gate config. The only config surface. |
| `context.md` | Scout | paths, tokens, components, routes, risks. |
| `audit.json` | Auditor (enriched from gate) | score, dimensions, prioritized issues. |
| `baseline.json` | CLI, once | measurements before the run. Never overwritten. |
| `plan.md` | Planner | atomic tasks with `owner`, `files`, `done`, `gate`, `retries`. |
| `log.md` | everyone | append-only history. |
| `decisions.md` | everyone | choices that future agents must not re-litigate. |
| `gate/last.json` | gate | machine-readable results of the last run. |
| `report.md` | loop | before/after scorecard. |

Read `.ui/decisions.md` and `.ui/log.md` before changing anything. They exist so
you do not repeat a dead end that a previous agent already paid for.

## The gate is the judge

Never claim a UI change is done without a passing gate. It prints text and
numbers; you do not need vision to act on it.

```bash
ui-anything gate                       # all enabled checks
ui-anything gate --checks a11y,motion   # targeted
ui-anything gate --json                 # artifact only
ui-anything gate --require-all          # skips become failures
```

Checks: `typecheck`, `lint`, `build`, `tokens`, `motion`, `dom`, `a11y`
(axe-core), `console`, `fps` (long tasks + frame pacing while scrolling), and
opt-in `lighthouse`.

Exit code `0` means every enabled check passed. Anything else means the work is
not done, regardless of how good it looks.

## Rules that override style preferences

1. **Tokens first.** Colors, spacing, radii, shadows, type and motion values live
   in `.ui/tokens.json` and in the project's token layer. A hardcoded `#hex`
   outside a token file fails the gate.
2. **Composited motion only.** `transform` and `opacity`. `prefers-reduced-motion`
   is mandatory once anything animates.
3. **Measure, don't admire.** No "looks better", no screenshots. If a claim
   cannot be expressed as a number or a `file:line`, it is not a result.
4. **One task per diff.** The plan is the only scheduler. Do not batch tasks to
   save a commit.
5. **Never disable a check to pass it.** If a rule is wrong for the project, the
   human edits `.ui/project.json`.

## Workflow for a single agent turn

1. `ui-anything status` — where is the loop?
2. If the queue is empty or stale: `ui-anything run "<request>" --yes` (or run the
   phases yourself with the role prompts in `agents/`).
3. When the gate fails: `ui-anything explain`, fix the first failed check, re-run.
4. Finish by quoting the before/after numbers from `.ui/report.md`.

## References

- `references/protocol.md` — file schemas and task format.
- `references/gate.md` — what each check measures and how to fix failures.
- `docs/` in the package — architecture, harness setup, usage examples.
