---
description: Show ui-anything queue, scores and the last gate result
---

Report the state of the UI loop. Read-only.

1. `ui-anything status` (add `--json` if you need to parse it).
2. Then print a compact table:
   - request, phase, current task
   - queue: total / done / failed / pending
   - gate: score, failed checks, skipped checks
   - baseline → current delta, if `.ui/baseline.json` exists
3. If tasks are `failed`, show the last gate findings for the first failed task
   and propose the next action (`ui-anything task --id <T#>`).
4. If `.ui/report.md` exists, mention the last run's duration and score delta.

Do not start implementing anything from this command.
