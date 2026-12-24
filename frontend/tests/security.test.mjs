// Static checks that the shipped frontend stays compatible with the strict CSP
// and never uses HTML-string sinks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsDir = path.join(root, 'js');

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('JS modules contain no dangerous sinks', async () => {
  const files = (await readdir(jsDir)).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('api.js') && files.includes('app.js') && files.includes('ui.js'));
  const banned = [
    /\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/,
    /new\s+Function\b/, /setTimeout\s*\(\s*['"`]/, /setInterval\s*\(\s*['"`]/, /\.setAttribute\(\s*['"]on/i,
    /createContextualFragment/, /DOMParser/,
  ];
  for (const f of files) {
    const src = stripComments(await readFile(path.join(jsDir, f), 'utf8'));
    for (const re of banned) assert.doesNotMatch(src, re, `${f} matches ${re}`);
  }
});

test('index.html has no inline scripts, styles or handlers and no external resources', async () => {
  const html = await readFile(path.join(root, 'index.html'), 'utf8');
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.match(m[1], /\bsrc="(?!https?:|\/\/)[^"]+"/, 'script must load a same-origin file');
    assert.equal(m[2].trim(), '', 'script must not have inline content');
  }
  assert.doesNotMatch(html, /<style\b/i, 'no <style> blocks');
  assert.doesNotMatch(html, /\sstyle\s*=/i, 'no style attributes');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /\b(?:src|href)\s*=\s*"(?:https?:)?\/\//i, 'no external resources');
  assert.doesNotMatch(html, /javascript:/i);
});

test('stylesheet loads nothing from other origins', async () => {
  const css = await readFile(path.join(root, 'styles.css'), 'utf8');
  assert.doesNotMatch(css, /@import/i);
  assert.doesNotMatch(css, /url\(\s*['"]?(?:https?:)?\/\//i);
});
