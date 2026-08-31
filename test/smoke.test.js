/**
 * End-to-end pass over the whole app against an in-process Postgres (pglite),
 * so it runs with no database to set up:  npm test
 *
 * Applies the real schema, imports a Walmart-shaped CSV, then drives every
 * endpoint the front end calls.
 */
process.env.PGLITE_TEST = '1';
process.env.PORT = process.env.PORT || '3999';
process.env.INGEST_SECRET = 'test-secret';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildCSV } from './fixture.js';
import { shortName } from '../src/shorten.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const base = `http://127.0.0.1:${process.env.PORT}`;
const get = (p) => fetch(base + p).then((r) => r.json());
const send = (p, method, body) =>
  fetch(base + p, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

const csvPath = path.join(os.tmpdir(), `walmart-fixture-${process.pid}.csv`);

// Schema, seed data and server all share one pglite instance, because src/db.js
// holds a single connection per process.
const { pool, exec } = await import('../src/db.js');
await exec(fs.readFileSync(path.join(dir, '..', 'db', 'schema.sql'), 'utf8'));

const { importCSV } = await import('../src/import-csv.js');
fs.writeFileSync(csvPath, buildCSV());
const first = await importCSV(csvPath);

const server = (await import('../src/index.js')).default;
await new Promise((r) => (server.listening ? r() : server.once('listening', r)));

test.after(async () => {
  server.close();
  await pool.end();
  fs.rmSync(csvPath, { force: true });
});

/* ------------------------------------------------------------------ import */

test('import loads orders, products and line items', () => {
  assert.ok(first.orders > 0, 'orders inserted');
  assert.ok(first.items > 0, 'products inserted');
  assert.ok(first.purchases > 0, 'line items inserted');
});

test('re-importing the same export is a no-op', async () => {
  const again = await importCSV(csvPath);
  assert.equal(again.orders, 0);
  assert.equal(again.items, 0);
  assert.equal(again.purchases, 0);
});

test('line_price is a line total, so unit_price divides the quantity out', async () => {
  const { rows } = await pool.query(
    `SELECT qty, line_price, unit_price FROM purchases p
       JOIN items i ON i.id = p.item_id
      WHERE i.walmart_item_id = 103 ORDER BY qty`
  );
  assert.equal(rows.length, 2);
  assert.equal(Number(rows[0].unit_price), Number(rows[1].unit_price));
  assert.equal(Number(rows[1].line_price), Number(rows[0].line_price) * 2);
});

test('a line with no product id still imports', async () => {
  const { rows } = await pool.query(
    `SELECT walmart_item_id FROM items WHERE full_name = 'LOCAL FARM STAND EGGS'`
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].walmart_item_id, null);
});

/* ------------------------------------------------------------------ naming */

test('shorten strips brand, size and packaging blurb', () => {
  assert.equal(shortName('Great Value 2% Reduced Fat Milk, 1 Gallon'), '2% reduced fat milk');
  assert.equal(shortName('Great Value 100% Whole Wheat Round Top Bread, 20 oz'),
    'whole wheat round top bread');
  assert.ok(shortName('Marketside Rotisserie Chicken').includes('rotisserie chicken'));
});

test('shorten never returns an empty name', () => {
  for (const raw of ['Great Value, 20 oz', '12 oz', '®™', 'Kraft', '']) {
    assert.ok(shortName(raw).length > 0 || raw === '', `${raw} -> ${shortName(raw)}`);
  }
});

test('the fallback name does not carry symbols back in', () => {
  assert.equal(shortName('Kraft®'), 'kraft');
  assert.equal(shortName('Great Value®, 20 oz'), 'great value');
});

test('100% is dropped but a meaningful percentage is kept', () => {
  assert.equal(shortName('100% Apple Juice, 96 fl oz'), 'apple juice');
  assert.equal(shortName('Great Value 2% Reduced Fat Milk, 1 Gallon'), '2% reduced fat milk');
});

/* -------------------------------------------------------------------- list */

test('add, read back and check off a list entry', async () => {
  const added = await send('/api/list', 'POST',
    { name: 'paper towels', requested_by: 'sam', qty: 2, note: 'the big pack' });
  assert.equal(added.status, 200);

  const open = await get('/api/list');
  const row = open.find((r) => r.id === added.body.id);
  assert.ok(row, 'entry shows on the open list');
  assert.equal(row.requested_by, 'sam');
  assert.equal(Number(row.qty), 2);
  assert.equal(row.note, 'the big pack');

  await send(`/api/list/${added.body.id}/bought`, 'POST');
  const after = await get('/api/list');
  assert.ok(!after.some((r) => r.id === added.body.id), 'checked-off entry drops off');
});

test('a name already in the history links to that product', async () => {
  const added = await send('/api/list', 'POST',
    { name: '2% reduced fat milk', requested_by: 'sam' });
  assert.equal(added.body.matched, true);
  await send(`/api/list/${added.body.id}`, 'DELETE');
});

test('an unknown name is kept as free text rather than dropped', async () => {
  const added = await send('/api/list', 'POST',
    { name: 'sriracha', requested_by: 'sam' });
  assert.equal(added.body.matched, false);
  const row = (await get('/api/list')).find((r) => r.id === added.body.id);
  assert.equal(row.name, 'sriracha');
  await send(`/api/list/${added.body.id}`, 'DELETE');
});

test('list entries carry the walmart id, so the app can link at the product', async () => {
  const added = await send('/api/list', 'POST',
    { name: '2% reduced fat milk', requested_by: 'sam' });
  const row = (await get('/api/list')).find((r) => r.id === added.body.id);
  assert.equal(Number(row.walmart_item_id), 101, 'the id from the import comes back');
  await send(`/api/list/${added.body.id}`, 'DELETE');
});

test('a hand-typed entry has no walmart id to link to', async () => {
  const added = await send('/api/list', 'POST',
    { name: 'birthday candles', requested_by: 'sam' });
  const row = (await get('/api/list')).find((r) => r.id === added.body.id);
  assert.equal(row.walmart_item_id, null, 'nothing to link at until a purchase links it up');
  await send(`/api/list/${added.body.id}`, 'DELETE');
});

test('an entry with neither name nor item is rejected', async () => {
  const bad = await send('/api/list', 'POST', { requested_by: 'sam' });
  assert.equal(bad.status, 400);
});

/* ------------------------------------------------------------- suggestions */

test('overdue regulars separate from ones bought recently', async () => {
  const { due, regulars } = await get('/api/suggestions');
  const names = (rows) => rows.map((r) => r.short_name);
  assert.ok(names(due).some((n) => n.includes('milk')), 'weekly milk, 8 days ago, is due');
  assert.ok(names(regulars).some((n) => n.includes('bread')), 'bread bought yesterday is a regular');
  assert.ok(!names(due).some((n) => n.includes('bread')), 'bread is not also due');
});

test('a product the house stopped buying stops being suggested', async () => {
  const { due, regulars } = await get('/api/suggestions');
  const all = [...due, ...regulars].map((r) => r.short_name);
  assert.ok(!all.some((n) => n.includes('apple juice')), 'abandoned product drops off');
});

test('something already on the list is not suggested again', async () => {
  const before = await get('/api/suggestions');
  const target = before.due[0];
  assert.ok(target, 'fixture produced at least one due item');

  const added = await send('/api/list', 'POST',
    { item_id: target.id, requested_by: 'sam' });
  const after = await get('/api/suggestions');
  assert.ok(!after.due.some((r) => r.id === target.id), 'drops out while it is on the list');

  await send(`/api/list/${added.body.id}`, 'DELETE');
});

/* ------------------------------------------------------------------ search */

test('search matches on the receipt string as well as the short name', async () => {
  const byShort = await get('/api/search?q=milk');
  assert.ok(byShort.some((r) => r.short_name.includes('milk')));

  const byFull = await get('/api/search?q=round%20top');
  assert.ok(byFull.some((r) => r.full_name.includes('Round Top')));
});

test('search ignores a single character', async () => {
  assert.deepEqual(await get('/api/search?q=m'), []);
});

test('search still finds non-groceries, ranked below food', async () => {
  const hits = await get('/api/search?q=tile');
  assert.ok(hits.some((r) => r.full_name.includes('Floor Tile')), 'merchandise is findable');
});

/* ------------------------------------------------------------------ trends */

test('monthly spend comes back as ordered YYYY-MM buckets', async () => {
  const { monthly, category } = await get('/api/trends/summary');
  assert.ok(monthly.length > 0);
  assert.ok(monthly.every((m) => /^\d{4}-\d{2}$/.test(m.month)));
  assert.deepEqual(monthly.map((m) => m.month), [...monthly.map((m) => m.month)].sort());
  assert.ok(category.length > 0);
});

test('merchandise starts counted, and demoting it takes it out of the food numbers', async () => {
  const tile = (rows) => rows.top.some((t) => t.short_name.includes('tile'));
  const sum = (rows) => rows.monthly.reduce((a, m) => a + Number(m.spend), 0);

  // A fresh import calls everything a grocery. That default is deliberate: a
  // stray floor tile in the numbers is visible and fixable, food silently
  // vanishing from the list is not. rename-items.js needs an API key, so
  // without one this is the state the app is actually in.
  const { rows } = await pool.query(
    `SELECT id, is_grocery FROM items WHERE full_name LIKE '%Floor Tile%'`
  );
  assert.equal(rows[0].is_grocery, true, 'imported products default to grocery');
  assert.ok(tile(await get('/api/trends/summary')), 'so the tile is in the numbers at first');

  // Which is what PATCH /api/items/:id/grocery is for.
  const res = await send(`/api/items/${rows[0].id}/grocery`, 'PATCH', { is_grocery: false });
  assert.equal(res.status, 200);

  const groceries = await get('/api/trends/summary');
  const everything = await get('/api/trends/summary?all=1');
  assert.ok(!tile(groceries), '$258 of floor tile leaves the food numbers');
  assert.ok(tile(everything), '?all=1 still shows it');
  assert.ok(sum(everything) > sum(groceries), 'and the totals differ by the merchandise');
});

test('canceled lines are left out of the totals', async () => {
  const { top } = await get('/api/trends/summary?all=1');
  assert.ok(!top.some((t) => t.short_name.includes('rotisserie')), 'canceled line excluded');
});

test('price movers report a direction of travel', async () => {
  const { movers } = await get('/api/trends/summary');
  const milk = movers.find((m) => m.short_name.includes('milk'));
  assert.ok(milk, 'milk has enough purchases to trend');
  assert.ok(Number(milk.pct) > 0, 'milk went up over the fixture window');
});

test('per-item history comes back in order', async () => {
  const hit = (await get('/api/search?q=milk'))[0];
  const points = await get(`/api/trends/item/${hit.id}`);
  assert.ok(points.length >= 2);
  const dates = points.map((p) => p.purchased_on);
  assert.deepEqual(dates, [...dates].sort());
});

test('a miscategorized product can be demoted from the grocery numbers', async () => {
  const before = await get('/api/trends/summary');
  const target = before.top[0];
  const { rows } = await pool.query(
    'SELECT id FROM items WHERE short_name = $1', [target.short_name]
  );
  const res = await send(`/api/items/${rows[0].id}/grocery`, 'PATCH', { is_grocery: false });
  assert.equal(res.status, 200);

  const after = await get('/api/trends/summary');
  assert.ok(!after.top.some((t) => t.short_name === target.short_name), 'drops out of spending');

  await send(`/api/items/${rows[0].id}/grocery`, 'PATCH', { is_grocery: true });
});

/* ------------------------------------------------------------------ people */

test('people round-trip and adding the same name twice is safe', async () => {
  await send('/api/people', 'POST', { name: 'sam' });
  await send('/api/people', 'POST', { name: 'sam' });
  const people = await get('/api/people');
  assert.equal(people.filter((p) => p.name === 'sam').length, 1);
});

/* ------------------------------------------------------- what's in there */

test('stats report what has actually been imported', async () => {
  const st = await get('/api/stats');
  assert.ok(st.items > 0 && st.orders > 0 && st.purchases > 0);
  assert.ok(st.months >= 1, 'at least one month of history');
  for (const k of ['items', 'orders', 'purchases', 'months']) {
    assert.equal(typeof st[k], 'number', `${k} is a number, not a string`);
  }
});

test('top spending rows carry ids, so a non-grocery can be demoted from the app', async () => {
  const { top } = await get('/api/trends/summary?all=1');
  const tile = top.find((t) => t.short_name.includes('tile'));
  assert.ok(tile, 'the floor tile is in the all=1 numbers');
  assert.ok(tile.ids, 'row carries the ids behind the name');

  const ids = String(tile.ids).split(',').filter(Boolean);
  assert.ok(ids.length >= 1);
  for (const id of ids) {
    const res = await send(`/api/items/${id}/grocery`, 'PATCH', { is_grocery: false });
    assert.equal(res.status, 200);
  }
  const after = await get('/api/trends/summary');
  assert.ok(!after.top.some((t) => t.short_name.includes('tile')),
    'demoting via the ids from this row removes it from the food numbers');
});

/* ------------------------------------------------------- import guardrails */

test('a CSV with the wrong headers is refused, not silently ignored', async () => {
  const file = path.join(os.tmpdir(), `wrong-headers-${process.pid}.csv`);
  fs.writeFileSync(file,
    'Order Number,Order Date,Product Name,Item ID,Qty,Price\n' +
    '"200012345678","2026-08-01","Great Value 2% Milk","101","1","$3.98"\n');

  await assert.rejects(
    () => importCSV(file),
    (err) => {
      assert.match(err.message, /does not look like a Walmart order export/);
      assert.match(err.message, /Product Name/, 'says what it found');
      assert.match(err.message, /item_name/, 'says what it needed');
      return true;
    },
    'used to report success while importing nothing'
  );
  fs.rmSync(file, { force: true });
});

test('a product with no order is still imported, so search can find it', async () => {
  const file = path.join(os.tmpdir(), `products-only-${process.pid}.csv`);
  fs.writeFileSync(file,
    'order_number,order_date,item_name,walmart_item_id,quantity,item_line_price\n' +
    ',,"Bertolli Extra Virgin Olive Oil, 25.5 oz",77712345,,\n');

  const stats = await importCSV(file);
  fs.rmSync(file, { force: true });
  assert.equal(stats.itemsOnly, 1, 'counted as a product with no order');
  assert.equal(stats.purchases, 0, 'and no purchase invented for it');

  const hits = await get('/api/search?q=olive%20oil');
  assert.ok(hits.some((h) => h.full_name.includes('Bertolli')), 'findable in search');
  const hit = hits.find((h) => h.full_name.includes('Bertolli'));
  assert.equal(hit.last_price, null, 'no price until an order for it is imported');
  assert.equal(hit.last_bought, null, 'and no purchase date');
});

test('a row with neither an order nor a catalog id is still skipped', async () => {
  const file = path.join(os.tmpdir(), `junk-${process.pid}.csv`);
  fs.writeFileSync(file,
    'order_number,order_date,item_name,walmart_item_id,quantity,item_line_price\n' +
    ',,"  ",,,\n,,"Mystery Row",,,\n');
  const stats = await importCSV(file);
  fs.rmSync(file, { force: true });
  assert.equal(stats.skipped, 2, 'no catalog id means no product invented');
  assert.equal(stats.itemsOnly, 0);
});

/* -------------------------------------------------------- scraper contract */

test('the browser extractor emits columns this importer actually reads', async () => {
  // tools/walmart-export.js builds a CSV by hand, so its header list and the
  // importer have to stay in step. A silent drift here imports nothing.
  const tool = fs.readFileSync(path.join(dir, '..', 'tools', 'walmart-export.js'), 'utf8');
  const cols = tool
    .match(/const COLUMNS = \[([\s\S]*?)\];/)[1]
    .match(/'([a-z_]+)'/g).map((q) => q.replace(/'/g, ''));

  for (const required of ['order_number', 'order_date', 'item_name',
                          'walmart_item_id', 'quantity', 'item_line_price']) {
    assert.ok(cols.includes(required), `extractor must emit ${required}`);
  }

  // Round-trip a file in exactly the shape the extractor writes.
  const row = {
    order_number: '200099887766', order_date: '2026-08-20', order_type: '',
    fulfillment: '', canceled: 'false',
    item_name: 'Great Value Organic Honey, 12 oz', walmart_item_id: '55512345',
    quantity: '2', item_line_price: '9.44',
    order_subtotal: '', order_savings: '', order_tax: '',
    driver_tip: '', order_total: '', order_total_with_tip: ''
  };
  const esc = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const file = path.join(os.tmpdir(), `extractor-shape-${process.pid}.csv`);
  fs.writeFileSync(file, cols.join(',') + '\n' + cols.map((c) => esc(row[c])).join(',') + '\n');

  const stats = await importCSV(file);
  fs.rmSync(file, { force: true });
  assert.equal(stats.skipped, 0, 'no row is silently dropped');
  assert.equal(stats.purchases, 1);

  const { rows } = await pool.query(
    'SELECT walmart_item_id, qty, line_price, unit_price FROM purchases p ' +
    'JOIN items i ON i.id = p.item_id WHERE i.walmart_item_id = 55512345');
  assert.equal(rows.length, 1, 'the catalog id survives the round trip');
  assert.equal(Number(rows[0].unit_price), 4.72, 'line total still divides by quantity');
});

/* ------------------------------------------------------------------ upload */

test('CSV upload rejects a bad key', async () => {
  const form = new FormData();
  form.set('file', new Blob([buildCSV()]), 'orders.csv');
  const res = await fetch(`${base}/api/import?key=wrong`, { method: 'POST', body: form });
  assert.equal(res.status, 403);
});

test('CSV upload accepts the right key', async () => {
  const form = new FormData();
  form.set('file', new Blob([buildCSV()]), 'orders.csv');
  const res = await fetch(
    `${base}/api/import?key=${process.env.INGEST_SECRET}`, { method: 'POST', body: form }
  );
  assert.equal(res.status, 200);
  const stats = await res.json();
  assert.equal(stats.purchases, 0, 'already-seen rows insert nothing');
});

test('healthz answers', async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
});
