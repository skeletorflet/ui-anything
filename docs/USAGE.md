# Usage playbooks

Five concrete runs, in increasing ambition. Each one ends with a measurable claim.

---

## 1. Zero-risk measurement (no model calls)

```bash
ui-anything init
ui-anything gate --verbose
ui-anything audit --no-agent          # deterministic audit.json
```

Use when: you inherited a codebase, you need a number for a ticket, or you want a
baseline before letting an agent touch anything.

Deliverable: `.ui/audit.json`, `.ui/baseline.json`, and a scorecard you can paste.

---

## 2. Accessibility sprint

```bash
ui-anything init --url http://localhost:3000
ui-anything gate --checks a11y,dom,console --verbose
ui-anything run "reach zero axe violations on /, /pricing and /settings" --yes --commit
```

Why it works: axe gives exact selectors and rule ids, so the implementer has
unambiguous targets, and `a11y` + `dom` + `console` are cheap enough to run after
every attempt.

Expect: 3–8 tasks (labels, alt text, contrast tokens, heading order, focus rings).

---

## 3. Design-token migration

```bash
ui-anything gate --checks tokens --verbose        # how many literals, where?
ui-anything run "replace every hardcoded color with a token and shrink the palette" --yes --commit
```

The planner will start with `T1 — Establish design tokens`, because the design
system role owns `.ui/tokens.json` and every later task depends on it.

Ratchet the threshold as you go: `maxHardcodedColors: 200 → 50 → 0`.

---

## 4. Motion + performance pass

```bash
ui-anything gate --checks motion,fps --verbose
ui-anything run "make the scroll and the hover states smooth and reduced-motion aware" --yes
```

What the gate measures: non-composited transitions, layout-animating keyframes,
`transition: all`, missing `prefers-reduced-motion`, p95 frame time during a
scripted scroll, and long tasks. `fps` is the only check that needs a real browser
run, so it is the most expensive; use `--fast` between attempts.

---

## 5. Full UI upgrade, behind a branch

```bash
git checkout -b ui-upgrade
ui-anything init --url http://localhost:3000 --serve "npm run --silent dev"
ui-anything gate --update-baseline
ui-anything run "make the dashboard hierarchy obvious, consistent, and usable on a phone" \
  --yes --commit --max-tasks 8 --time-budget 90
ui-anything status
cat .ui/report.md
```

Review the commit log, not the diff: one commit per gate-verified task. If a task
is wrong, revert one commit and remove the task from `.ui/plan.md` — the rest of
the queue still stands.

Then run it again. The audit is now measured against the new code, so the second
run plans different work: it converges instead of repeating itself.

---

## Writing a request that produces a good plan

| Bad | Why | Better |
| --- | --- | --- |
| "make it pop" | unmeasurable → invented tasks | "make the primary action obvious on every screen; 1 `h1` per page; accent used once per view" |
| "fix the design" | unbounded | "unify spacing on a 4px scale and reduce font sizes to 6 steps" |
| "improve accessibility" | vague scope | "zero critical/serious axe violations on the three main routes" |
| "make it faster" | not a UI check | "p95 frame time under 20ms while scrolling the dashboard; no long tasks" |

The planner is instructed to reject any `done:` it cannot verify with the gate.
Give it something verifiable and the whole loop gets sharper.

---

## Operating it well

- **Baseline once, at the start.** `--update-baseline` overwrites it; do that only
  when you intentionally start a new campaign.
- **Keep `.ui/` in git.** The plan, decisions and report are the audit trail.
  `.ui/gate/*.json` is ignored (regenerated each run).
- **Read `decisions.md` before a new run.** It is how you stop an agent from undoing
  a deliberate choice.
- **Never lower a threshold inside a task.** Change `.ui/project.json` as a human,
  commit it separately, and say why.
- **Use `--fast` for iteration, the full gate for acceptance.** Cheap checks
  during retries, everything before you merge.
- **Fail loudly in CI.** `gate --require-all` in the PR job; a skip is a lie in CI.
