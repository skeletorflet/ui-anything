import test from "node:test";
import assert from "node:assert/strict";
import { contrast, composite, contrastRatio, parseColor, requiredContrast, toHex } from "../src/gate/color.mjs";

test("parses hex in every length", () => {
  assert.deepEqual(parseColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor("#000000"), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor("#7c5cff"), { r: 124, g: 92, b: 255, a: 1 });
  assert.equal(parseColor("#00000080")?.a, 128 / 255);
});

test("parses rgb/hsl and percentages", () => {
  assert.deepEqual(parseColor("rgb(10, 20, 30)"), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(parseColor("rgba(0,0,0,0.5)"), { r: 0, g: 0, b: 0, a: 0.5 });
  assert.deepEqual(parseColor("hsl(0, 100%, 50%)"), { r: 255, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor("rgb(100% 0% 0%)"), { r: 255, g: 0, b: 0, a: 1 });
});

test("rejects garbage instead of guessing", () => {
  assert.equal(parseColor("not-a-color"), null);
  assert.equal(parseColor(""), null);
  assert.equal(parseColor("var(--x)"), null);
});

test("black on white is 21:1, white on white is 1:1", () => {
  assert.equal(contrast("#000", "#fff"), 21);
  assert.equal(contrast("#fff", "#ffffff"), 1);
});

test("the classic #999 on white failure is detected", () => {
  const ratio = contrast("#999999", "#ffffff");
  assert.ok(ratio !== null && ratio > 2.8 && ratio < 2.9);
  assert.ok(ratio < 4.5);
});

test("composite blends alpha onto a backdrop", () => {
  const blended = composite({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(blended, { r: 128, g: 128, b: 128, a: 1 });
});

test("contrastRatio is symmetric", () => {
  const a = /** @type {any} */ (parseColor("#123456"));
  const b = /** @type {any} */ (parseColor("#abcdef"));
  assert.equal(contrastRatio(a, b), contrastRatio(b, a));
});

test("requiredContrast follows WCAG large-text rules", () => {
  assert.equal(requiredContrast(16), 4.5);
  assert.equal(requiredContrast(24), 3);
  assert.equal(requiredContrast(19, 700), 3);
  assert.equal(requiredContrast(19, 400), 4.5);
});

test("toHex round-trips", () => {
  assert.equal(toHex(/** @type {any} */ (parseColor("#7c5cff"))), "#7c5cff");
  assert.equal(toHex(/** @type {any} */ (parseColor("#ffffff00"))), "#ffffff00");
});

test("unparseable pairs return null rather than a fake number", () => {
  assert.equal(contrast("currentcolor2", "#fff"), null);
});
