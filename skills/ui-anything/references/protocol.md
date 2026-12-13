# .ui/ protocol

Five files plus a gate artifact. That is the whole coordination surface.

## `.ui/project.json`

```json
{
  "version": 1,
  "request": "make the dashboard feel premium",
  "harness": "pi",
  "stack": { "framework": { "name": "Next.js" }, "scripts": {}, "commands": {} },
  "gate": {
    "profile": "standard",
    "checks": ["typecheck", "lint", "build", "tokens", "motion", "dom", "a11y", "console", "fps"],
    "url": "http://localhost:3000",
    "serve": null,
    "axe": { "impacts": ["critical", "serious"], "maxViolations": 0 },
    "dom": { "maxImagesWithoutAlt": 0, "maxH1": 1 },
    "fps": { "p95FrameMs": 26, "maxLongTasks": 2 },
    "tokens": { "strict": true, "maxHardcodedColors": 0 },
    "motion": { "maxFindings": 0, "requireReducedMotion": true },
    "lighthouse": { "enabled": false }
  }
}
```

`url` null + `serve` set means "start the app, then audit it". When `url` already
answers, the gate reuses it and leaves it running.

## `.ui/plan.md`

```markdown
## Tasks

- [ ] T1 — Establish design tokens from the current palette
  - owner: design-system
  - depends: —
  - files: .ui/tokens.json, src/styles/**
  - done: tokens.json has color/space/radius/shadow/type/motion scales; 0 hex literals in src/components/**
  - gate: tokens,typecheck
  - retries: 3
  - notes: free text for the implementer
```

- Status: `[ ]` pending, `[~]` active, `[x]` done, `[!]` failed.
- Only the CLI rewrites statuses.
- `depends` is a comma list of task ids (must be earlier tasks).
- `gate` is a comma list of check ids; empty means "the default set".
- `retries` is the attempt budget for one task (1–10).

## `.ui/audit.json`

```json
{
  "version": 1,
  "generatedAt": "2026-01-01T00:00:00.000Z",
  "summary": "Failing: a11y, tokens.",
  "score": 62,
  "dimensions": { "accessibility": { "score": 40, "issues": 6 }, "tokens": { "score": 0, "issues": 3 } },
  "gate": { "passed": false, "score": 62, "failed": ["a11y"], "checks": [] },
  "metrics": { "axeViolations": 4, "hardcodedColors": 37, "uniqueFontFamilies": 5, "p95FrameMs": 34 },
  "issues": [
    {
      "id": "A1",
      "severity": "critical",
      "dimension": "accessibility",
      "title": "Primary button has no accessible name",
      "evidence": "src/components/Button.tsx:42 axe:button-name",
      "impact": "Screen readers announce an unlabeled button.",
      "fix": "Add aria-label or visible text; keep the icon aria-hidden.",
      "gate": "a11y"
    }
  ]
}
```

The CLI writes the measured skeleton; the Auditor replaces `issues` + `summary`
only. Invalid JSON is rejected and the measured version is restored.

## `.ui/state.json`

Loop checkpoint: `phase`, `currentTask`, `attempts` per task. `ui-anything run
--resume` continues from an existing `context.md` + `audit.json` + `plan.md`.

## `.ui/gate/last.json`

The gate artifact: `passed`, `score`, `failed[]`, `skipped[]`, and per check
`status`, `summary`, `findings[]` (`rule`, `message`, `file`, `line`, `help`),
`details` (raw error lines, axe nodes, FPS samples, computed styles).
