const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const postcss = require('postcss');

const stylesheet = postcss.parse(fs.readFileSync('src/shared/workspace.css', 'utf8'));

function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [red, green, blue] = hex.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

for (const mode of ['light', 'dark']) {
  test(`workspace ${mode} semantic colours meet text and control contrast`, () => {
    const tokens = new Map();
    stylesheet.walkRules(rule => {
      if (rule.selector === '.df-shell' || rule.selector === `html[data-theme="${mode}"] .df-shell`) {
        rule.walkDecls(/^--/, decl => tokens.set(decl.prop, decl.value));
      }
    });
    function resolve(name, seen = new Set()) {
      assert.ok(!seen.has(name), 'Circular token ' + name);
      const value = tokens.get(name);
      assert.ok(value, 'Missing workspace token ' + name);
      const alias = value.match(/^var\((--[\w-]+)\)$/);
      return alias ? resolve(alias[1], seen.add(name)) : value;
    }
    function check(foreground, background, minimum = 4.5) {
      const a = luminance(resolve('--' + foreground));
      const b = luminance(resolve('--' + background));
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(ratio >= minimum, `${foreground} on ${background} = ${ratio.toFixed(2)}:1`);
    }
    for (const surface of ['ws-canvas', 'ws-surface', 'df-raised', 'df-row-alt', 'df-row-hover', 'df-highlight', 'df-sunk']) {
      for (const text of ['color-ink', 'df-muted', 'ws-info', 'ws-critical']) check(text, surface);
      check('df-focus', surface, 3);
      check('df-field-line', surface, 3);
    }
    for (const tone of ['critical', 'warning', 'info', 'success']) check('ws-' + tone, 'ws-' + tone + '-fill');
    check('df-action-text', 'df-action');
    check('df-action-text', 'df-action-hover');
    check('df-rail-text', 'df-shell-surface');
    check('df-focus-dark', 'df-rail-current');
    check('df-inverse-danger', 'color-graphite');
    check('df-rail-text', 'color-graphite');
    check('df-inverse', 'df-shell-ink');
    check('df-chart-tip-ink', 'df-chart-tip');
  });
}
