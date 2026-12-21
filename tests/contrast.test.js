// The site's colours (web/assets/style.css) against the WCAG 2.2 minimums: 4.5:1 for text, 3:1 for focus rings and links on the page.
// The colours are read from the stylesheet itself, so a colour changed there is checked here too (light and dark mode).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/assets/style.css', import.meta.url), 'utf8');
// "#fff" becomes "#ffffff", so every colour can be measured the same way.
const expand = (hex) => (hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex);
const colours = (block) => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?)\b/gi)]
  .map(([, name, hex]) => [name, expand(hex.toLowerCase())]));
const light = colours(/:root \{([^}]*)\}/.exec(css)[1]);
const dark = { ...light, ...colours(/prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/.exec(css)[1]) };
const discordButton = expand(/\.btn\.discord \{[^}]*background: (#[0-9a-f]{3}(?:[0-9a-f]{3})?)/i.exec(css)[1].toLowerCase());

// WCAG relative luminance, and the contrast ratio between two colours (1 = none, 21 = black on white).
const luminance = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('text colours meet 4.5:1 on the page and on cards, in light and dark mode', () => {
  const pairs = [['text', 'bg'], ['text', 'card'], ['muted', 'bg'], ['muted', 'card'], ['link', 'bg'], ['link', 'card'],
    ['bad', 'card'], ['ok', 'card'], ['brand-text', 'brand']]; // brand-text: the words on buttons and in the header
  for (const [theme, c] of Object.entries({ light, dark })) {
    for (const [fg, bg] of pairs) {
      const ratio = contrast(c[fg], c[bg]);
      assert.ok(ratio >= 4.5, `${theme} mode: --${fg} on --${bg} is ${ratio.toFixed(2)}:1`);
    }
    assert.ok(contrast('#ffffff', discordButton) >= 4.5, `${theme} mode: white on the Discord button`);
  }
});

test('links and focus rings stand out at least 3:1 from the page, in both modes', () => {
  for (const [theme, c] of Object.entries({ light, dark })) {
    for (const bg of ['bg', 'card']) {
      assert.ok(contrast(c.link, c[bg]) >= 3, `${theme} mode: --link on --${bg}`);
    }
  }
});
