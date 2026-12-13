import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ensureProject } from "../src/protocol.mjs";
import { runGate } from "../src/gate/index.mjs";
import { resolveModule } from "../src/gate/browser.mjs";
import { copyFixture, removeDir, REPO_ROOT } from "./helpers.mjs";

const playwright = resolveModule("playwright", [REPO_ROOT]);
const hasBrowser = Boolean(playwright) && fs.existsSync(playwright.replace(/index\.(js|mjs|cjs)$/, ".local-browsers")) === false;

const skip = !playwright ? "playwright is not installed" : false;

test("browser checks pass the cleaned fixture and capture styles", { skip, timeout: 240_000 }, async () => {
  const dir = copyFixture("good");
  const port = 4200;
  const previous = process.env.PORT;
  process.env.PORT = String(port);
  try {
    const project = ensureProject({
      cwd: dir,
      request: "verify the browser audit",
      gatePatch: { url: `http://localhost:${port}`, serve: "node server.mjs" },
    });
    const result = await runGate({
      cwd: dir,
      project,
      checks: ["dom", "a11y", "console", "fps"],
      persist: true,
    });

    const byId = Object.fromEntries(result.checks.map((check) => [check.id, check]));
    const unmeasured = result.checks.filter((check) => check.status === "skip");
    if (unmeasured.length > 0) {
      // A machine without a Chromium build is a legitimate environment, not a bug.
      assert.ok(unmeasured.every((check) => /browser|playwright|chromium|executable/i.test(`${check.summary} ${check.details?.hint ?? ""}`)));
      return;
    }

    assert.equal(byId.a11y.status, "pass", JSON.stringify(byId.a11y.findings.slice(0, 3)));
    assert.equal(byId.dom.status, "pass", JSON.stringify(byId.dom.findings.slice(0, 3)));
    assert.equal(byId.console.status, "pass");
    assert.equal(byId.fps.status, "pass");
    assert.equal(result.passed, true);

    const styles = byId.dom.details.styles?.[0]?.styles;
    assert.ok(styles?.body, "computed styles for body are captured");
    assert.equal(typeof styles.body.fontSize, "string");
    assert.ok(byId.dom.details.metrics?.[0]?.metrics?.uniqueFontFamilies >= 1);

    const browserJson = JSON.parse(fs.readFileSync(path.join(dir, ".ui", "gate", "browser.json"), "utf8"));
    assert.equal(browserJson.fatal, null);
    assert.ok(browserJson.routes.length === 1);
    assert.equal(typeof browserJson.routes[0].fps.frames, "number");
    assert.ok(browserJson.routes[0].fps.frames > 10, "requestAnimationFrame samples were collected");
    assert.equal(typeof browserJson.routes[0].fps.p95FrameMs, "number");
    assert.equal(browserJson.routes[0].reducedMotion.mediaMatches, true);
  } finally {
    if (previous === undefined) delete process.env.PORT;
    else process.env.PORT = previous;
    removeDir(dir);
  }
});

test("browser checks catch real accessibility and console failures", { skip, timeout: 240_000 }, async () => {
  const dir = copyFixture("app");
  const port = 4201;
  const previous = process.env.PORT;
  process.env.PORT = String(port);
  try {
    const project = ensureProject({
      cwd: dir,
      gateConfig: undefined,
      gatePatch: { url: `http://localhost:${port}`, serve: "node server.mjs" },
    });
    const result = await runGate({ cwd: dir, project, checks: ["dom", "a11y", "console"], persist: false });
    const byId = Object.fromEntries(result.checks.map((check) => [check.id, check]));
    if (byId.a11y.status === "skip") return;

    assert.equal(byId.a11y.status, "fail");
    const rules = new Set(byId.a11y.findings.map((finding) => finding.rule));
    const diagnostic = JSON.stringify({
      rules: [...rules],
      axe: byId.a11y.details,
      findings: byId.a11y.findings.slice(0, 3).map((finding) => finding.message),
    }).slice(0, 700);
    assert.ok(rules.has("axe:image-alt"), `expected image-alt. ${diagnostic}`);
    assert.ok(rules.has("axe:button-name") || rules.has("axe:label"), "expected a naming violation");
    assert.equal(byId.console.status, "fail");
    assert.equal(byId.dom.status, "fail");
    assert.ok(byId.dom.findings.some((finding) => finding.rule === "duplicate-id"));
    assert.ok(byId.dom.findings.some((finding) => finding.rule === "horizontal-overflow") === false);
  } finally {
    if (previous === undefined) delete process.env.PORT;
    else process.env.PORT = previous;
    removeDir(dir);
  }
});
