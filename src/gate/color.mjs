/**
 * Color math used by the token check.
 *
 * The gate is not allowed to look at a screenshot, so "does this text read on
 * that surface" has to become a number. WCAG 2.1 relative luminance, applied to
 * whatever the project's palette says.
 */

const NAMED = /** @type {Record<string, string>} */ ({
  black: "#000000",
  white: "#ffffff",
  transparent: "rgba(0,0,0,0)",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  navy: "#000080",
  teal: "#008080",
  maroon: "#800000",
  olive: "#808000",
  lime: "#00ff00",
  aqua: "#00ffff",
  cyan: "#00ffff",
  fuchsia: "#ff00ff",
  magenta: "#ff00ff",
  yellow: "#ffff00",
  orange: "#ffa500",
  purple: "#800080",
  rebeccapurple: "#663399",
  currentcolor: "#000000",
});

/**
 * @typedef {{ r: number, g: number, b: number, a: number }} RGBA
 */

/**
 * @param {string} input
 * @returns {RGBA | null}
 */
export function parseColor(input) {
  if (typeof input !== "string") return null;
  const value = input.trim().toLowerCase();
  if (value === "") return null;

  if (NAMED[value]) return parseColor(NAMED[value]);
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  const hex = value.match(/^#([0-9a-f]{3,8})$/i);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 4) {
      const [r, g, b, a] = digits.split("").map((digit) => Number.parseInt(digit + digit, 16));
      return { r, g, b, a: a == null ? 1 : a / 255 };
    }
    if (digits.length === 6 || digits.length === 8) {
      const r = Number.parseInt(digits.slice(0, 2), 16);
      const g = Number.parseInt(digits.slice(2, 4), 16);
      const b = Number.parseInt(digits.slice(4, 6), 16);
      const a = digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
    return null;
  }

  const rgb = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const [r, g, b] = parts.slice(0, 3).map((part) => channel(part));
    const a = parts.length > 3 ? alpha(parts[3]) : 1;
    if ([r, g, b, a].some((channelValue) => channelValue == null || Number.isNaN(channelValue))) return null;
    return { r, g, b, a };
  }

  const hsl = value.match(/^hsla?\(([^)]+)\)$/);
  if (hsl) {
    const parts = hsl[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const h = Number.parseFloat(parts[0]);
    const s = Number.parseFloat(parts[1]) / 100;
    const l = Number.parseFloat(parts[2]) / 100;
    if ([h, s, l].some((part) => Number.isNaN(part))) return null;
    const a = parts.length > 3 ? alpha(parts[3]) : 1;
    return { ...hslToRgb(h, s, l), a };
  }

  return null;
}

/** @param {string} part */
function channel(part) {
  if (part.endsWith("%")) return Math.round((Number.parseFloat(part) / 100) * 255);
  return Math.round(Number.parseFloat(part));
}

/** @param {string} part */
function alpha(part) {
  const value = part.endsWith("%") ? Number.parseFloat(part) / 100 : Number.parseFloat(part);
  return Number.isFinite(value) ? value : 1;
}

/**
 * @param {number} h degrees
 * @param {number} s 0..1
 * @param {number} l 0..1
 */
function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const gray = Math.round(l * 255);
    return { r: gray, g: gray, b: gray };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const to = (/** @type {number} */ t) => {
    let temp = t;
    if (temp < 0) temp += 1;
    if (temp > 1) temp -= 1;
    if (temp < 1 / 6) return p + (q - p) * 6 * temp;
    if (temp < 1 / 2) return q;
    if (temp < 2 / 3) return p + (q - p) * (2 / 3 - temp) * 6;
    return p;
  };
  return {
    r: Math.round(to(hue + 1 / 3) * 255),
    g: Math.round(to(hue) * 255),
    b: Math.round(to(hue - 1 / 3) * 255),
  };
}

/**
 * Blend a translucent color over a backdrop, so `rgba(0,0,0,.1)` on white can
 * still be measured instead of skipped.
 * @param {RGBA} color
 * @param {RGBA} backdrop
 */
export function composite(color, backdrop) {
  const a = color.a;
  return {
    r: Math.round(color.r * a + backdrop.r * (1 - a)),
    g: Math.round(color.g * a + backdrop.g * (1 - a)),
    b: Math.round(color.b * a + backdrop.b * (1 - a)),
    a: 1,
  };
}

/**
 * @param {RGBA} color
 */
export function relativeLuminance(color) {
  const channelValue = (/** @type {number} */ value) => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const r = channelValue(color.r);
  const g = channelValue(color.g);
  const b = channelValue(color.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG contrast ratio, 1..21.
 * @param {RGBA} foreground
 * @param {RGBA} background
 */
export function contrastRatio(foreground, background) {
  const fg = foreground.a < 1 ? composite(foreground, background) : foreground;
  const bg = background.a < 1 ? composite(background, { r: 255, g: 255, b: 255, a: 1 }) : background;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * @param {RGBA} color
 */
export function toHex(color) {
  const hex = (/** @type {number} */ value) => value.toString(16).padStart(2, "0");
  const base = `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`;
  return color.a < 1 ? `${base}${hex(Math.round(color.a * 255))}` : base;
}

/**
 * Contrast between two color strings; null when either side is unparseable.
 * @param {string} foreground
 * @param {string} background
 */
export function contrast(foreground, background) {
  const fg = parseColor(foreground);
  const bg = parseColor(background);
  if (!fg || !bg) return null;
  return Number(contrastRatio(fg, bg).toFixed(2));
}

/**
 * WCAG threshold for a given text size and weight.
 * @param {number} fontSizePx
 * @param {number} fontWeight
 */
export function requiredContrast(fontSizePx, fontWeight = 400) {
  const large = fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
  return large ? 3 : 4.5;
}
