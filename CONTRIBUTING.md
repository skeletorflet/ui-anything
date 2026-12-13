# Contributing

## Setup

```bash
git clone https://github.com/skeletorflet/ui-anything
cd ui-anything
npm install
npm test
```

To make the CLI available everywhere while you work on it:

```bash
npm link        # global `ui-anything` follows the working tree
npm rm -g ui-anything   # undo
```

`npm test` runs 70 tests. The browser tests boot a fixture app and exercise
Playwright + axe for real; if no Chromium build is available they skip with a
reason instead of failing.

## Ground rules

1. **The gate is the contract.** A change that makes a check pass by weakening
   the check is rejected. Add a check instead of removing one.
2. **No runtime dependencies.** The CLI must install instantly and never collide
   with a project's dependency tree. Playwright/axe/lighthouse are resolved at
   gate time from the target project.
3. **Everything an agent needs must be text.** If a feature requires looking at a
   screenshot to verify, it does not belong in the loop.
4. **Prompts are code.** Changes to `agents/*.md` need a test or a fixture that
   demonstrates the behavior they promise.
5. **One task per diff** — the same rule the loop enforces.

## Adding a gate check

1. `src/gate/<name>.mjs` exporting `check<Name>({ cwd, gate, project, tokens })`.
2. Return `{ id, label, status, durationMs, summary, findings, details }` where
   each finding is `{ severity, rule, message, file?, line?, snippet?, help? }`.
3. Register the id in `CHECK_IDS` and its weight in `WEIGHTS`
   (`src/gate/index.mjs`), and add a default config block in `DEFAULT_GATE`
   (`src/protocol.mjs`).
4. Add a fixture case and a test in `test/gate-static.test.mjs`.
5. Document it in `skills/ui-anything/references/gate.md`.

## Adding an agent role

1. `agents/<role>.md` with frontmatter: `name: ui-<role>`, `description`,
   `tools:` (canonical names: read, grep, find, ls, bash, edit, write),
   `writes:`, `reads:`.
2. The body must state: what to read first, what to write, the exact output
   schema, and the rules that are non-negotiable.
3. Register it in `mapOwner()` if the Planner can assign it.
4. Add it to `READ_ONLY_ROLES` / `HARD_READ_ONLY_ROLES` if it must not edit code.

## Releasing

```bash
npm version minor          # updates package.json + git tag
# update CHANGELOG.md
npm publish
git push --follow-tags
```
