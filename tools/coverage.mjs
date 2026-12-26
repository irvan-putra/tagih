#!/usr/bin/env node
// Measures what the site's own scripts execute in a real browser.
//
//     node tools/coverage.mjs
//
// Serves web/ over http, loads the page in headless Chrome, creates an invoice
// through the page's own form, adds a second item, saves it, and opens the menu,
// then prints the ranges V8 executed in web/tagih.js and in the page's inline
// script. Exits non-zero when a check fails, so a run that breaks the page is
// red.
//
// Needs Node 22 or newer (the CDP client is the global WebSocket) and a
// Chrome/Chromium binary (CHROME_PATH overrides the search).

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { collect } = require('./v8-coverage.cjs');

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
  const file = join(SITE, path === '/' ? 'index.html' : path);
  try {
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId
  );
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result.value;
}

async function waitFor(cdp, sessionId, sleep, expression, done, tries = 200) {
  let value = '';
  for (let i = 0; i < tries; i += 1) {
    value = await evaluate(cdp, sessionId, expression);
    if (done(value)) return value;
    await sleep(100);
  }
  return value;
}

let result;
try {
  result = await collect({
    url: base,
    settleMs: 300,
    setup: async ({ cdp, sessionId, sleep }) => {
      const start = await evaluate(
        cdp,
        sessionId,
        'JSON.stringify([document.getElementById("list").textContent.trim(), document.getElementById("foot").textContent])'
      );
      const [list, foot] = JSON.parse(start);
      check('the page starts with an empty list and its local-first note', list.length > 0 && foot.includes('nothing leaves this device'), `${list.slice(0, 40)} / ${foot}`);

      await evaluate(cdp, sessionId, 'document.getElementById("btn-new").click()');
      const form = await waitFor(
        cdp,
        sessionId,
        sleep,
        'JSON.stringify([document.getElementById("ov-form").hidden, !!document.getElementById("f-client"), document.getElementById("f-number").value])',
        (v) => JSON.parse(v)[1] === true
      );
      const [hidden, hasClient, number] = JSON.parse(form);
      check('the new-invoice form opens with a number already filled in', hidden === false && hasClient && number.length > 0, form);

      await evaluate(
        cdp,
        sessionId,
        '(function () { document.getElementById("f-client").value = "PT Contoh"; var rows = document.querySelectorAll("#f-items .row"); rows[0].querySelector(\'input[data-k=desc]\').value = "design work"; rows[0].querySelector(\'input[data-k=desc]\').dispatchEvent(new Event("input", {bubbles: true})); rows[0].querySelector(\'input[data-k=qty]\').value = "2"; rows[0].querySelector(\'input[data-k=qty]\').dispatchEvent(new Event("input", {bubbles: true})); rows[0].querySelector(\'input[data-k=price]\').value = "500000"; rows[0].querySelector(\'input[data-k=price]\').dispatchEvent(new Event("input", {bubbles: true})); })()'
      );

      const rows = await evaluate(
        cdp,
        sessionId,
        '(function () { document.getElementById("f-additem").click(); return document.querySelectorAll("#f-items .row").length; })()'
      );
      check('the form adds a second item row', rows === 2, String(rows));

      // The added row is empty, and an invoice with an empty line is refused, so the row is
      // removed again through the page's own delete button: that is the path being measured.
      const removed = await evaluate(
        cdp,
        sessionId,
        '(function () { document.querySelectorAll("#f-items .row button[data-del]")[1].click(); return document.querySelectorAll("#f-items .row").length; })()'
      );
      check('the delete button removes that row', removed === 1, String(removed));

      await evaluate(cdp, sessionId, 'document.getElementById("f-save").click()');
      const saved = await waitFor(
        cdp,
        sessionId,
        sleep,
        'JSON.stringify([document.getElementById("ov-form").hidden, document.getElementById("list").textContent.indexOf("PT Contoh") !== -1, document.querySelectorAll("#list .card").length])',
        (v) => JSON.parse(v)[0] === true
      );
      const [formHidden, named, cards] = JSON.parse(saved);
      check('saving closes the form and lists the invoice by client', formHidden === true && named === true, saved);
      check('the list holds one invoice', cards === 1, String(cards));

      await evaluate(cdp, sessionId, 'document.getElementById("btn-menu").click()');
      const menu = await waitFor(
        cdp,
        sessionId,
        sleep,
        'JSON.stringify([document.getElementById("ov-menu").hidden, document.querySelectorAll("#ov-menu button").length])',
        (v) => JSON.parse(v)[0] === false
      );
      check('the menu opens with its actions', JSON.parse(menu)[0] === false && JSON.parse(menu)[1] >= 4, menu);
    },
  });
} finally {
  server.close();
}

for (const { name, ok, detail } of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' :: got ' + detail}`);
}

const totals = new Map();
for (const entry of result.scripts) {
  if (!entry.url) continue;
  let covered = 0;
  let total = 0;
  for (const fn of entry.functions) {
    for (const range of fn.ranges) {
      total += 1;
      if (range.count > 0) covered += 1;
    }
  }
  const previous = totals.get(entry.url) || { covered: 0, total: 0 };
  totals.set(entry.url, { covered: previous.covered + covered, total: previous.total + total });
}
const files = [...totals.entries()]
  .map(([url, counts]) => ({ url, ...counts }))
  .sort((a, b) => a.url.localeCompare(b.url));
const covered = files.reduce((n, f) => n + f.covered, 0);
const total = files.reduce((n, f) => n + f.total, 0);
console.log(`browser coverage (tagih): ${files.length} scripts, ranges ${covered}/${total}`);
for (const f of files) console.log(`  ${new URL(f.url).pathname} ${f.covered}/${f.total}`);
for (const error of result.consoleErrors) console.error(`page error: ${error}`);

process.exit(checks.every((c) => c.ok) ? 0 : 1);
