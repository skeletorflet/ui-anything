---
description: Measure the UI with the deterministic gate and write a prioritized audit
argument-hint: "[url]"
---

Audit the current UI. No code changes.

1. `ui-anything init` if `.ui/project.json` is missing.
2. `ui-anything gate --require-all --verbose` — capture every PASS/FAIL/SKIP line.
3. `ui-anything audit` — writes `.ui/audit.json` and prints the scorecard.
4. Summarize for the user, in this order:
   - gate score and which checks failed
   - blocking axe violations (rule id, selector, fix)
   - hardcoded colors / font families / radii counts (design debt)
   - p95 frame time and long tasks during scroll
   - the top 5 issues with `file:line`

If a check is `SKIP`, say which prerequisite is missing and the exact command to
install it. Never present a skipped check as a pass.
