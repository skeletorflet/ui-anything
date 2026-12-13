/**
 * Test runner that works on every platform and Node >= 20.
 *
 * `node --test test/*.test.mjs` relies on the shell expanding the glob (Linux,
 * macOS) or on Node 21+ expanding it itself (not Node 20, not PowerShell), so
 * the file list is resolved here and passed explicitly.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const dir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const files = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => path.join("test", name));

const result = spawnSync(process.execPath, ["--test", "--test-reporter=spec", ...files], {
  stdio: "inherit",
  cwd: path.resolve(dir, ".."),
});

process.exit(result.status ?? 1);
