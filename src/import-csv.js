/**
 * Import a Walmart order-history CSV export.
 *
 *   node src/import-csv.js path/to/walmart-orders.csv
 *
 * Idempotent: re-running the same file, or a newer export that overlaps, only
 * inserts what's missing. Run it every time you pull a fresh export.
 *
 * Expected columns (extra ones are ignored, missing optional ones are fine):
 *   order_number, order_date, order_type, fulfillment, canceled,
 *   item_name, walmart_item_id, quantity, item_line_price,
 *   order_subtotal, order_savings, order_tax, driver_tip,
 *   order_total, order_total_with_tip
 */
import fs from 'node:fs';
import { pool, query } from './db.js';
import { shortName } from './shorten.js';

function parseCSV(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift().map((h) => h.trim());
  return rows
    .filter((r) => r.length > 1)
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

const num = (v) => {
  const n = Number(String(v).replace(/[$,]/g, '').trim());
  return Number.isFinite(n) ? n : null;
};
const bool = (v) => String(v).toLowerCase() === 'true';

export async function importCSV(filePath, { onProgress } = {}) {
  const rows = parseCSV(fs.readFileSync(filePath, 'utf8'));
  const stats = { orders: 0, purchases: 0, items: 0, skipped: 0 };

  // ---- orders ------------------------------------------------------------
  const seen = new Set();
  for (const r of rows) {
    if (!r.order_number || seen.has(r.order_number)) continue;
    seen.add(r.order_number);
    const res = await query(
      `INSERT INTO orders (order_number, order_date, order_type, fulfillment,
                           subtotal, savings, tax, tip, total, total_with_tip)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (order_number) DO UPDATE SET
         total = COALESCE(EXCLUDED.total, orders.total),
         total_with_tip = COALESCE(EXCLUDED.total_with_tip, orders.total_with_tip),
         tip = COALESCE(EXCLUDED.tip, orders.tip)
       RETURNING (xmax = 0) AS inserted`,
      [
        r.order_number, r.order_date, r.order_type || null, r.fulfillment || null,
        num(r.order_subtotal), num(r.order_savings), num(r.order_tax),
        num(r.driver_tip), num(r.order_total), num(r.order_total_with_tip)
      ]
    );
    if (res.rows[0].inserted) stats.orders++;
  }

  // ---- items + purchases -------------------------------------------------
  for (const r of rows) {
    if (!r.item_name || !r.order_number) { stats.skipped++; continue; }

    const wid = r.walmart_item_id ? num(r.walmart_item_id) : null;
    let itemId;

    if (wid) {
      const res = await query(
        `INSERT INTO items (walmart_item_id, full_name, short_name)
         VALUES ($1,$2,$3)
         ON CONFLICT (walmart_item_id) DO UPDATE SET full_name = EXCLUDED.full_name
         RETURNING id, (xmax = 0) AS inserted`,
        [wid, r.item_name, shortName(r.item_name)]
      );
      itemId = res.rows[0].id;
      if (res.rows[0].inserted) stats.items++;
    } else {
      // Third-party / in-store lines sometimes have no product id.
      const found = await query('SELECT id FROM items WHERE full_name = $1', [r.item_name]);
      if (found.rows[0]) itemId = found.rows[0].id;
      else {
        const res = await query(
          `INSERT INTO items (full_name, short_name) VALUES ($1,$2) RETURNING id`,
          [r.item_name, shortName(r.item_name)]
        );
        itemId = res.rows[0].id;
        stats.items++;
      }
    }

    const res = await query(
      `INSERT INTO purchases (order_number, item_id, qty, line_price, purchased_on, canceled)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (order_number, item_id) DO UPDATE SET
         qty = EXCLUDED.qty,
         line_price = COALESCE(EXCLUDED.line_price, purchases.line_price)
       RETURNING (xmax = 0) AS inserted`,
      [
        r.order_number, itemId, num(r.quantity) || 1,
        num(r.item_line_price), r.order_date, bool(r.canceled)
      ]
    );
    if (res.rows[0].inserted) stats.purchases++;
    if (onProgress && stats.purchases % 100 === 0) onProgress(stats);
  }

  return stats;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node src/import-csv.js <walmart-orders.csv>');
    process.exit(1);
  }
  const stats = await importCSV(file);
  console.log(
    `Imported: ${stats.orders} new orders, ${stats.items} new products, ` +
    `${stats.purchases} new line items (${stats.skipped} rows skipped).`
  );
  await pool.end();
}
