import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(TESTS_DIR, "..");
export const FIXTURES = path.join(TESTS_DIR, "fixtures");
export const CLI = path.join(REPO_ROOT, "bin", "ui-anything.mjs");

/**
 * Copy a fixture into a throwaway directory so tests never pollute the repo.
 * @param {string} name
 */
export function copyFixture(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ui-anything-${name}-`));
  fs.cpSync(path.join(FIXTURES, name), dir, { recursive: true });
  return dir;
}

/** @param {string} dir */
export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Strip ANSI escapes so assertions do not depend on terminal detection. */
export function plain(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}
