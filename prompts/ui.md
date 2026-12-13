---
description: Run the ui-anything loop — audit, plan, implement task by task, gate every change
argument-hint: "<what to improve>"
---

Run the ui-anything loop for: `$ARGUMENTS`

Do this in order. Do not skip steps because the request "seems simple".

1. `ui-anything status` — if `.ui/` is missing, run `ui-anything init` first.
2. `ui-anything run "$ARGUMENTS" --yes --commit` — this runs
   Scout → Auditor → Planner → implement/gate retries → final audit.
3. Read `.ui/report.md`. Quote the **before/after numbers** in your answer
   (gate score, axe violations, hardcoded colors, p95 frame time).
4. If the gate failed, run `ui-anything explain`, fix the first failed check,
   then re-run `ui-anything gate`.

Rules:

- Never claim a UI change is done without a passing `ui-anything gate`.
- Never edit `.ui/plan.md` statuses by hand; the CLI owns them.
- Never silence a check (`ui-anything-ignore`, lowered thresholds) to pass.
- If the agent runner is not detected, pass `--agent-runner pi|claude|codex|opencode`.
