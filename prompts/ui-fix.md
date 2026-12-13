---
description: Fix failing gate checks, one check at a time, until the gate passes
argument-hint: "[check id, e.g. a11y or tokens]"
---

The gate is failing. Fix it. Scope: `$ARGUMENTS` (empty = all failed checks).

1. `ui-anything explain` — read the triage. If `.ui/gate/last.json` is stale, run
   `ui-anything gate` first.
2. Work **one check at a time**, starting with the first failed one.
3. After each fix: `ui-anything gate --checks <id>`.
4. When the targeted check passes, run the full `ui-anything gate`.
5. Update `.ui/decisions.md` with anything a future agent must not undo.

Hard rules:

- Fix the cause, never the rule. No new `ui-anything-ignore`, no threshold edits,
  no deleted tests, no `transition: all` "temporarily".
- If a check cannot pass because the environment is missing a dependency, stop
  and report the exact install command — do not fake a pass.
- If the same finding survives two real attempts, run `ui-anything explain` and
  escalate with the two attempts described.
