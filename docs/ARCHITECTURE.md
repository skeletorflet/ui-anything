# Architecture

```
┌──────────────────────────── ui-anything CLI (Node, no deps) ────────────────────────────┐
│                                                                                          │
│  setup      installs skill + agents + commands into Pi / Claude / OpenCode / Codex        │
│  init       detects the stack, writes .ui/project.json                                    │
│  gate       runs measurable checks, writes .ui/gate/last.json, exits 0/1                  │
│  run        Scout → Audit → Plan → [implement → gate → retry] → Audit → report            │
│  explain    triage of the last failure (Gate role, read-only)                             │
│                                                                                          │
└───────────────┬──────────────────────────────┬───────────────────────────────────────────┘
                │ spawns one process per role  │ reads/writes
                ▼                              ▼
     pi / claude / codex / opencode        .ui/ blackboard
     (prompt on stdin)                     context.md · audit.json · plan.md
                                           log.md · decisions.md · report.md · gate/*
```

## Why files instead of chat

A conversation is a lossy channel with a hard size limit. Files are:

- **resumable** — a crashed run continues from `plan.md`, not from scrollback.
- **inspectable** — a human can diff the plan and the decision log.
- **harness-agnostic** — the same loop works in four CLIs with four different
  context formats.
- **auditable** — every claim has a file on disk behind it.

## Why the gate is deterministic

Code models do not reliably see rendered output. A gate that says "looks good"
is a coin flip. A gate that says `p95 frame time 34ms > 26ms` is actionable by a
model that cannot see anything. So the gate never renders an image and never asks
for an opinion: it prints numbers, selectors and `file:line`.

## Role boundaries

| Role | May write | Cannot |
| --- | --- | --- |
| Scout | `.ui/context.md` | touch code |
| Auditor | `issues`/`summary` in `.ui/audit.json` | touch code |
| Planner | `.ui/plan.md` | touch code |
| Design system | tokens + primitives | theme other components |
| UX | states, copy, markup | change the visual language |
| Motion | transitions, interactions | animate layout properties |
| Implementer | files in the task's scope | expand scope |
| Gate | nothing | edit code |

The CLI enforces the mechanical part: read-only roles run with `--tools` limited
to reads (Pi), `--permission-mode plan` (Claude), or `--sandbox read-only` (Codex).

## Task lifecycle

```
pending ──▶ active ──▶ done
                  └──▶ failed (after retries, or on a blocked dependency)
```

Every attempt is a fresh subprocess with the exact previous gate feedback in the
prompt. Three attempts with the same error is a signal to escalate, not to retry.

## Design choices worth knowing

- **Prompt on stdin.** Avoids argv limits and Windows `.cmd` quoting, and is
  supported by all four CLIs.
- **No runtime dependencies.** The CLI installs instantly and cannot break a
  project's dependency tree. Playwright/axe/lighthouse are resolved from the
  target project (or the CLI's own devDependencies) at gate time.
- **Skip is loud.** Missing Playwright does not silently pass; it prints the
  install command and `--require-all` turns it into a failure.
- **Agent enrichment is optional.** If the model writes an invalid `audit.json`,
  the measured version wins. The loop never depends on model output being valid
  JSON to make progress.
