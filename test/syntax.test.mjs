import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { REPO_ROOT } from "./helpers.mjs";
import { walk } from "../src/util.mjs";

test("every shipped module parses (node --check)", () => {
  const files = walk(path.join(REPO_ROOT, "src"))
    .concat(walk(path.join(REPO_ROOT, "bin")))
    .filter((file) => /\.(mjs|js)$/.test(file));

  assert.ok(files.length > 10, `expected the source tree, found ${files.length} files`);

  const broken = [];
  for (const file of files) {
    const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (result.status !== 0) broken.push(`${path.relative(REPO_ROOT, file)}: ${result.stderr.split("\n")[0]}`);
  }
  assert.deepEqual(broken, []);
});

test("the package manifest points at files that exist", async () => {
  const fs = await import("node:fs");
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, pkg.bin["ui-anything"])));
  for (const file of pkg.files) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, file)), `missing published file: ${file}`);
  }
  assert.ok(pkg.pi.skills.every((entry) => fs.existsSync(path.join(REPO_ROOT, entry.replace(/\/$/, "")))));
  assert.ok(pkg.pi.extensions.every((entry) => fs.existsSync(path.join(REPO_ROOT, entry))));
});

test("every agent role file has frontmatter with a description", async () => {
  const fs = await import("node:fs");
  const dir = path.join(REPO_ROOT, "agents");
  for (const name of fs.readdirSync(dir).filter((file) => file.endsWith(".md"))) {
    const text = fs.readFileSync(path.join(dir, name), "utf8");
    assert.ok(text.startsWith("---"), `${name} must start with frontmatter`);
    assert.match(text, /^description: .{20,}/m, `${name} needs a real description`);
    assert.match(text, /^tools: /m, `${name} needs a tools line`);
  }
});
