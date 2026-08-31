import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from './db.js';
import { importCSV } from './import-csv.js';

const app = express();
const dir = path.dirname(fileURLToPath(import.meta.url));
const upload = multer({ dest: os.tmpdir() });

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(dir, '..', 'public')));

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(500).json({ error: err.message });
  });

/* ---------------------------------------------------------------- people */

app.get('/api/people', wrap(async (_req, res) => {
  const { rows } = await query('SELECT name FROM people ORDER BY id');
  res.json(rows);
}));

app.post('/api/people', wrap(async (req, res) => {
  const { rows } = await query(
    `INSERT INTO people (name) VALUES ($1)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING name`,
    [String(req.body.name || '').trim()]
  );
  res.json(rows[0]);
}));

/* ------------------------------------------------------------------ list */

app.get('/api/list', wrap(async (_req, res) => {
  const { rows } = await query(
    `SELECT le.id,
            COALESCE(i.short_name, le.free_text) AS name,
            i.full_name,
            COALESCE(i.category, 'other')        AS category,
            -- Walmart's own catalog id, so the app can link straight to the
            -- product instead of making anyone search for it again. Null for
            -- entries typed by hand that no purchase has linked up yet.
            i.walmart_item_id,
            le.qty, le.note, le.requested_by,
            (SELECT unit_price FROM purchases p
              WHERE p.item_id = i.id AND NOT p.canceled
              ORDER BY purchased_on DESC LIMIT 1) AS last_price
       FROM list_entries le
       LEFT JOIN items i ON i.id = le.item_id
      WHERE le.status = 'open'
      ORDER BY category, le.created_at`
  );
  res.json(rows);
}));

app.post('/api/list', wrap(async (req, res) => {
  const { item_id, name, requested_by, qty, note } = req.body;

  let id = item_id || null;
  if (!id && name) {
    // Exact match on a name we already know, else park it as free text.
    const hit = await query(
      `SELECT id FROM items
        WHERE lower(short_name) = lower($1) OR lower(full_name) = lower($1)
        LIMIT 1`,
      [String(name).trim()]
    );
    id = hit.rows[0]?.id ?? null;
  }
  if (!id && !name) return res.status(400).json({ error: 'name or item_id required' });

  const { rows } = await query(
    `INSERT INTO list_entries (item_id, free_text, requested_by, qty, note)
     VALUES ($1, $2, $3, COALESCE($4,1), $5) RETURNING id`,
    [id, id ? null : String(name).trim(), requested_by || 'someone', qty, note || null]
  );
  res.json({ id: rows[0].id, matched: Boolean(id) });
}));

app.post('/api/list/:id/bought', wrap(async (req, res) => {
  await query(`UPDATE list_entries SET status='bought', closed_at=now() WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
}));

app.delete('/api/list/:id', wrap(async (req, res) => {
  await query(`UPDATE list_entries SET status='removed', closed_at=now() WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
}));

/* ----------------------------------------------------------- quick picks */
/*
 * "Most bought" is the wrong ranking for this household: the 40 most-frequent
 * products only account for about a third of line items, because most products
 * are bought once. So rank by how overdue a repeat purchase is instead, using
 * each item's own median gap between orders. Items with no rhythm never
 * surface here — they're reachable through search.
 */

const DUE_SQL = `
WITH gaps AS (
  SELECT item_id, purchased_on,
         purchased_on - LAG(purchased_on) OVER (PARTITION BY item_id ORDER BY purchased_on) AS gap
    FROM purchases WHERE NOT canceled
),
cadence AS (
  SELECT item_id,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY gap) AS median_gap,
         COUNT(*) + 1 AS buys
    FROM gaps WHERE gap IS NOT NULL AND gap > 0
   GROUP BY item_id
  HAVING COUNT(*) >= 2
),
last AS (
  SELECT DISTINCT ON (item_id) item_id, purchased_on AS last_bought, unit_price AS last_price
    FROM purchases WHERE NOT canceled ORDER BY item_id, purchased_on DESC
)
SELECT i.id, i.short_name, i.full_name, i.category,
       c.buys, round(c.median_gap) AS median_gap,
       l.last_bought, l.last_price,
       (CURRENT_DATE - l.last_bought) AS days_since,
       round(((CURRENT_DATE - l.last_bought) / NULLIF(c.median_gap,0))::numeric, 2) AS overdue
  FROM cadence c
  JOIN last l USING (item_id)
  JOIN items i ON i.id = c.item_id
 WHERE i.is_grocery
   AND i.id NOT IN (SELECT item_id FROM list_entries WHERE status='open' AND item_id IS NOT NULL)
   -- Abandoned products look extremely "overdue" forever. If it's been more
   -- than three of its own cycles, the household moved on; stop suggesting it.
   AND (CURRENT_DATE - l.last_bought) <= GREATEST(c.median_gap * 3, 21)
`;

app.get('/api/suggestions', wrap(async (_req, res) => {
  const due = await query(
    `${DUE_SQL} AND (CURRENT_DATE - l.last_bought) >= c.median_gap * 0.7
     ORDER BY overdue DESC LIMIT 24`
  );
  const regulars = await query(
    `${DUE_SQL} AND (CURRENT_DATE - l.last_bought) < c.median_gap * 0.7
     ORDER BY c.buys DESC LIMIT 24`
  );
  res.json({ due: due.rows, regulars: regulars.rows });
}));

app.get('/api/search', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const { rows } = await query(
    `SELECT i.id, i.short_name, i.full_name, i.category,
            (SELECT unit_price FROM purchases p
              WHERE p.item_id = i.id AND NOT p.canceled
              ORDER BY purchased_on DESC LIMIT 1) AS last_price,
            (SELECT max(purchased_on) FROM purchases p
              WHERE p.item_id = i.id AND NOT p.canceled) AS last_bought
       FROM items i
      WHERE (lower(i.short_name) LIKE $1 OR lower(i.full_name) LIKE $1)
      ORDER BY i.is_grocery DESC,
               (lower(i.short_name) LIKE $2) DESC,
               last_bought DESC NULLS LAST
      LIMIT 15`,
    [`%${q.toLowerCase()}%`, `${q.toLowerCase()}%`]
  );
  res.json(rows);
}));

/* ---------------------------------------------------------------- trends */

app.get('/api/trends/summary', wrap(async (req, res) => {
  // Groceries only unless asked otherwise. Order totals are useless here —
  // they bundle a $258 floor-mat purchase in with the week's food — so spend
  // is summed from line items instead.
  const groceryOnly = req.query.all !== '1';
  const G = groceryOnly ? 'AND i.is_grocery' : '';

  const monthly = await query(
    `SELECT to_char(date_trunc('month', p.purchased_on), 'YYYY-MM') AS month,
            COUNT(DISTINCT p.order_number) AS orders,
            SUM(p.line_price)::numeric(10,2) AS spend
       FROM purchases p JOIN items i ON i.id = p.item_id
      WHERE NOT p.canceled ${G}
      GROUP BY 1 ORDER BY 1`
  );
  const top = await query(
    // Grouped by name, not id, so every size of milk reads as one line. The
    // ids come along because this list is where you notice a floor tile in
    // among the food, and it is the only place to act on it.
    `SELECT i.short_name, COUNT(DISTINCT p.order_number) AS trips,
            SUM(p.line_price)::numeric(10,2) AS spend,
            string_agg(DISTINCT i.id::text, ',') AS ids
       FROM purchases p JOIN items i ON i.id = p.item_id
      WHERE NOT p.canceled ${G}
      GROUP BY i.short_name ORDER BY spend DESC LIMIT 15`
  );
  const category = await query(
    `SELECT i.category, SUM(p.line_price)::numeric(10,2) AS spend
       FROM purchases p JOIN items i ON i.id = p.item_id
      WHERE NOT p.canceled ${G}
      GROUP BY i.category ORDER BY spend DESC`
  );
  const movers = await query(
    `WITH pts AS (
       SELECT item_id, purchased_on, unit_price,
              ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY purchased_on)      AS asc_n,
              ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY purchased_on DESC) AS desc_n,
              COUNT(*)    OVER (PARTITION BY item_id)                             AS n
         FROM purchases WHERE NOT canceled AND unit_price > 0
     )
     SELECT i.short_name,
            round(MAX(CASE WHEN asc_n = 1 THEN unit_price END), 2)  AS then_price,
            round(MAX(CASE WHEN desc_n = 1 THEN unit_price END), 2) AS now_price,
            round((MAX(CASE WHEN desc_n = 1 THEN unit_price END) /
                   NULLIF(MAX(CASE WHEN asc_n = 1 THEN unit_price END),0) - 1) * 100, 1) AS pct
       FROM pts JOIN items i ON i.id = pts.item_id
      WHERE n >= 4 ${G}
      GROUP BY i.short_name
      ORDER BY abs(MAX(CASE WHEN desc_n = 1 THEN unit_price END) /
                   NULLIF(MAX(CASE WHEN asc_n = 1 THEN unit_price END),0) - 1) DESC
      LIMIT 12`
  );

  res.json({
    monthly: monthly.rows,
    top: top.rows,
    category: category.rows,
    movers: movers.rows
  });
}));

// Fix a miscategorized product from the app.
app.patch('/api/items/:id/grocery', wrap(async (req, res) => {
  await query('UPDATE items SET is_grocery = $1 WHERE id = $2',
    [Boolean(req.body.is_grocery), req.params.id]);
  res.json({ ok: true });
}));

app.get('/api/trends/item/:id', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT purchased_on, unit_price, line_price, qty
       FROM purchases WHERE item_id = $1 AND NOT canceled ORDER BY purchased_on`,
    [req.params.id]
  );
  res.json(rows);
}));

// What the database actually holds. The Add grids and the Spending tab are
// empty until history is imported, and without this the app cannot tell the
// difference between "nothing imported" and "not enough to see a pattern".
app.get('/api/stats', wrap(async (_req, res) => {
  const { rows } = await query(
    `SELECT (SELECT count(*) FROM items)::int                       AS items,
            (SELECT count(*) FROM orders)::int                      AS orders,
            (SELECT count(*) FROM purchases WHERE NOT canceled)::int AS purchases,
            (SELECT count(DISTINCT date_trunc('month', purchased_on))
               FROM purchases WHERE NOT canceled)::int              AS months`
  );
  res.json(rows[0]);
}));

/* ------------------------------------------------------------ csv upload */

app.post('/api/import', upload.single('file'), wrap(async (req, res) => {
  if (req.query.key !== process.env.INGEST_SECRET) {
    return res.status(403).json({ error: 'bad key' });
  }
  if (!req.file) return res.status(400).json({ error: 'no file' });
  const stats = await importCSV(req.file.path);
  fs.unlink(req.file.path, () => {});
  res.json(stats);
}));

app.get('/healthz', (_req, res) => res.send('ok'));

const server = app.listen(process.env.PORT || 3000, () =>
  console.log(`listening on ${process.env.PORT || 3000}`)
);

export default server;
