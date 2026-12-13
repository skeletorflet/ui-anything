# Harness setup

`ui-anything setup` writes the same canonical assets into each harness's dialect.
Nothing is shared through a bridge or a protocol extension: every harness gets a
skill, agent definitions, command files and (where it makes sense) a managed block
in its instruction file.

```bash
ui-anything setup                          # detected harnesses, user scope
ui-anything setup --harness pi,claude      # explicit
ui-anything setup --scope project          # inside this repo (team-shared)
ui-anything setup --dry-run --verbose      # show every file first
ui-anything setup --uninstall
```

A manifest at `<base>/.ui-anything.json` records exactly what was installed.

## Pi

| Path | Content |
| --- | --- |
| `~/.pi/agent/skills/ui-anything/` | skill + `references/` |
| `~/.pi/agent/agents/ui-*.md` | 8 roles (frontmatter: `name`, `description`, `tools`) |
| `~/.pi/agent/prompts/ui*.md` | `/ui`, `/ui-audit`, `/ui-fix`, `/ui-status` |
| `~/.pi/agent/extensions/ui-anything.ts` | `ui_gate`, `ui_status`, `ui_run` tools + `/ui-anything` |
| `<cwd>/AGENTS.md` (project scope) | managed block with the rules |

```text
/ui make the settings page accessible and consistent
```

The extension shells out to the CLI, so the extension and the loop can never drift.
`pi install npm:ui-anything` gives you the same extension without `setup`.

## Claude Code

| Path | Content |
| --- | --- |
| `~/.claude/skills/ui-anything/` | skill |
| `~/.claude/agents/ui-*.md` | subagents (tools mapped to `Read/Grep/Glob/Bash/Edit/Write`) |
| `~/.claude/commands/ui*.md` | slash commands with `allowed-tools` |
| `~/.claude/CLAUDE.md` (user scope) or `<cwd>/CLAUDE.md` | managed block |

```text
/ui make the settings page accessible and consistent
```

Read-only roles run with `--permission-mode plan`; editing roles with
`--permission-mode acceptEdits`. `--unsafe` adds `--dangerously-skip-permissions`
(sandboxes only).

## OpenCode

| Path | Content |
| --- | --- |
| `~/.config/opencode/skill/ui-anything/` | skill |
| `~/.config/opencode/agent/ui-*.md` | subagents (`mode: subagent`, tools map) |
| `~/.config/opencode/command/ui*.md` | commands |
| `~/.config/opencode/AGENTS.md` | managed block |

```text
/ui make the settings page accessible and consistent
```

The loop runs the same way: `ui-anything run "<request>" --agent-runner opencode`.

## Codex

Codex has no subagent primitive, so the roles ship as plain prompt files and the
CLI owns the loop.

| Path | Content |
| --- | --- |
| `~/.codex/skills/ui-anything/` | skill |
| `~/.codex/agents/ui-*.md` | role prompts (no frontmatter) |
| `~/.codex/prompts/ui*.md` | prompt commands |
| `~/.codex/AGENTS.md` | managed block |

```bash
ui-anything run "make the settings page accessible" --agent-runner codex --yes
```

Codex runs read-only roles with `--sandbox read-only` and editing roles with
`--full-auto`.

## Any other agent

`--agent-runner print` writes the exact prompt of every phase to
`.ui/agents/<role>.prompt.md` and executes nothing. Feed those files to whatever
CLI you use:

```bash
ui-anything run "polish the checkout" --agent-runner print
cat .ui/agents/scout.prompt.md | your-agent-cli
```

Or set a template for a custom CLI:

```bash
export UI_ANYTHING_AGENT_CMD=my-agent
export UI_ANYTHING_AGENT_ARGS="--non-interactive --yes"
ui-anything run "polish the checkout" --agent-runner generic --yes
```

The prompt arrives on **stdin** for every runner. That is deliberate: it avoids
argv length limits, Windows `.cmd` quoting, and injectable shell metacharacters.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `run` says the runner is not installed | `ui-anything doctor`, then `--agent-runner pi\|claude\|codex\|opencode` |
| Windows cannot spawn the harness | The CLI unwraps `.cmd` shims automatically; if it still fails, set `UI_ANYTHING_BIN` / use `--agent-runner generic` |
| Gate skips `dom/a11y/console/fps` | `npm i -D playwright axe-core && npx playwright install chromium` |
| `playwright` launches but the app 404s | Set `gate.url` and `gate.serve` in `.ui/project.json`, or `ui-anything init --url … --serve …` |
| Dev server uses a weird port | The gate discovers URLs from server output; if it does not, pin `gate.url` |
| Hooks in Claude Code block edits | Re-run with `--unsafe` in a sandbox, or allow the tools in `--allowedTools` |
| A check is wrong for this project | Change `.ui/project.json` — never add ignores inside the task |

## Publishing this package

`npm publish` on this account requires 2FA, so the release path is:

```bash
# one-off per major, from a machine logged in as the maintainer
npm login
npm publish --otp=<6-digit code>

# after the first manual publish, configure npm trusted publishing
# (npmjs.com → package → Settings → Trusted publisher → GitHub Actions,
#  repository skeletorflet/ui-anything, workflow release.yml)
```

With trusted publishing configured, tagging is enough and no token is needed:

```bash
npm version patch          # bumps package.json + creates v0.1.1
git push --follow-tags     # triggers .github/workflows/release.yml
```

The workflow re-runs the suite (including Playwright + axe), asserts that the tag
matches `package.json`, publishes with `--provenance`, and opens a GitHub release.
If you prefer a token, create a **granular access token with "bypass 2FA"** for
this package only and store it as the `NPM_TOKEN` repository secret.
