# The gate

Every check prints `PASS`, `FAIL`, `WARN` or `SKIP`, a one-line summary, and
findings as `file:line message`. `SKIP` always carries the reason and the command
that enables it. Nothing here needs a screenshot.

## Checks

### `typecheck`, `lint`, `build`

Run the project's own scripts (`typecheck`/`type-check`/`tsc`, `lint`, `build`).
Fallback: local `tsc --noEmit` when `tsconfig.json` exists, local `eslint .` when
a config exists. Failure output is filtered to the actual error lines so an agent
does not have to parse the banner.

### `tokens`

Static scan of source files for literal colors (`#rgb`, `#rrggbbaa`, `rgb()`,
`hsl()`, `oklch()`, Tailwind arbitrary values like `bg-[#fff]`). Token sources
(`tokens.*`, `theme.*`, `variables.*`, `tailwind.config.*`) are exempt — that is
where literals belong. Also checks contrast of `text*` × `bg*`/`surface*` token
pairs (WCAG 4.5:1 by default).

Ignore a single line with `ui-anything-ignore`, a whole file with
`ui-anything-allow-colors` in its first 600 characters.

### `motion`

- Animating `width/height/top/left/margin/padding/font-size` (layout) → fail.
- `box-shadow/filter/background-position` transitions → warning.
- `transition: all` → warning.
- JS-driven layout animation (`animate={{ width: … }}`, `gsap.to(… width …)`) → fail.
- Animations exist but no `prefers-reduced-motion` → fail.

### `dom`

Playwright DOM audit: multiple/missing `h1`, heading order jumps, images without
`alt`, interactive controls without accessible names, duplicate ids, horizontal
overflow, text under 12px, missing `main`/`lang` (opt-in). Also captures computed
styles of key elements and design-debt counters: unique text colors, backgrounds,
font families, font sizes, radii, shadows.

### `a11y`

axe-core (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`) injected into the live
page. Only `critical`/`serious` violations block by default. Each finding carries
the rule id, impact, the failing selector and axe's remediation summary.

### `console`

Runtime `console.error` and uncaught exceptions per route. Zero by default: a
page that throws cannot be visually trusted.

### `fps`

Scrolls the page in steps and samples `requestAnimationFrame` deltas plus
`longtask` entries via `PerformanceObserver`. Fails when p95 frame time exceeds
the budget or too many long tasks run. Also reloads with
`prefers-reduced-motion: reduce` and reports how many animations still run.

### `lighthouse` (opt-in)

`--lighthouse` or `"lighthouse": { "enabled": true }`. Reports category scores
against minimums and the top opportunities with estimated savings.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | every enabled check passed (warnings allowed unless `--require-all`) |
| `1` | at least one check failed |
| `2` | the gate itself could not run (invalid config, broken artifact) |

## Turning a failure into a fix

Read `ui-anything explain`, or open `.ui/gate/last.json`. Fix the first failed
check, re-run only that check (`--checks a11y`), then run the full gate.

Never add `ui-anything-ignore` to silence a real problem, and never lower a
threshold in `.ui/project.json` as part of a UI task. Thresholds are a human
decision, made before the loop starts.
