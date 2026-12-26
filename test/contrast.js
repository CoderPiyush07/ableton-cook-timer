'use strict';
/** Headless check: text colour tokens in src/style.css meet WCAG AA (4.5:1) on the app surfaces. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'style.css'), 'utf8');
const rootBlock = css.match(/:root\s*{([^}]*)}/);
assert.ok(rootBlock, ':root block not found in src/style.css');
const vars = {};
for (const m of rootBlock[1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
  vars[m[1]] = m[2];
}

function luminance(hex) {
  const n = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg, bg) {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const AA_SMALL_TEXT = 4.5;
const textTokens = ['text', 'muted', 'faint'];
const surfaces = ['bg', 'panel'];

let passed = 0;
for (const token of textTokens) {
  for (const surface of surfaces) {
    passed += 1;
    const ratio = contrast(vars[token], vars[surface]);
    if (ratio < AA_SMALL_TEXT) {
      assert.fail(
        `AA contrast fails: --${token} (${vars[token]}) on --${surface} (${vars[surface]}) ` +
        `is ${ratio.toFixed(2)}:1, need at least ${AA_SMALL_TEXT}:1`,
      );
    }
  }
}
console.log(`ok ${passed} - text colour tokens meet WCAG AA on app surfaces`);
