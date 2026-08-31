# The List — working notes

A household grocery list with purchase history and spending trends. Node + Postgres
on Railway, vanilla PWA front end, no build step. `README.md` covers what it does and
how to deploy it; this file covers what is not obvious from reading the code.

## Commands

```bash
npm start          # serve on PORT (default 3000); needs DATABASE_URL
npm test           # 34 tests against in-process Postgres (pglite). No setup, no cleanup.
npm run migrate    # apply db/schema.sql — required once before first use
npm run import -- walmart-orders.csv
npm run rename     # optional; needs ANTHROPIC_API_KEY
```

`npm test` is the fast feedback loop and needs no database. Use it.

## The one thing that explains the most

**Purchase history only ever arrives by CSV import.** Checking an item off the list
sets `list_entries.status = 'bought'` and nothing else — `src/import-csv.js` holds the
only `INSERT INTO purchases` in the repo.

Consequences worth holding on to:

- The app never learns from its own use. Without imports it stays a shared list forever.
- `purchases` powers the "usually $3.98" on each row, both Add grids, the search
  ranking, and the whole Spending tab.
- Search is the exception: it reads `FROM items` and joins `purchases` only to
  decorate a hit, sorting `NULLS LAST`. **A product with no purchase history is still
  findable**, just ranked lower. That is why the importer accepts a row carrying a
  product with no order at all.

## Thresholds that make features look broken when they are not

- Add grids need **3+ purchases of an item on different dates** (`HAVING COUNT(*) >= 2`
  over the gaps, in `DUE_SQL`).
- Price movers need **4+** purchases (`WHERE n >= 4`).
- An item not bought within 3 of its own median cycles is treated as abandoned and
  drops off the suggestions on purpose.

So **one imported order yields zero suggestion tiles and no price trends.** That is
correct behaviour, not a bug. Verified by importing a single order and checking.

## `is_grocery` defaults to true, deliberately

`src/rename-items.js` demotes non-groceries by asking Claude per product, and it needs
`ANTHROPIC_API_KEY`. Without a key, everything counts as a grocery — so a $258 floor
tile really does land in the spending numbers. That is the intended trade: a stray
non-grocery is visible and fixable via `PATCH /api/items/:id/grocery`, whereas food
silently vanishing from the list is not. Two tests pin this; do not "fix" them.

## Getting data in — a person has to drive this

Walmart offers no order-history export on this account, and the order pages never show
`walmart_item_id`, which is the key the whole schema rests on. It is recoverable as the
last number in each product link.

`tools/walmart-export.js` is pasted into the browser console on a signed-in Walmart
page. **This cannot be automated away** — it runs inside a logged-in human's browser
session. An agent's job here is fixing the script and reading its output, not running it.

```
wm.grab()                      on one order's detail page: line items + order + date
wm.grab({ products: true })    on "Buy it again" / purchase history: products only,
                               which is all search needs
wm.save()                      download the accumulated CSV
wm.status()  wm.debug()  wm.reset()
```

**The check that actually validates a scrape:** sum the printed table's prices and
compare against the order's subtotal on the page. Confirmed to the cent on a real
order ($134.61 across 28 items).

### Every extractor bug so far came from the same place

Walmart's markup is messier than any mock. All four of these shipped and were caught
against real output — assume the fifth is waiting:

- **Rows link the same product twice** (thumbnail and name), so "stop at exactly one
  link" ended the ancestor walk early and every price came back empty. Counts distinct
  item ids now.
- **`textContent` joins adjacent nodes with no separator**, so `Qty 1` beside a review
  count read as `Qty 156`. `innerText` does not help — it only breaks on block
  boundaries and these are inline spans. It walks text nodes and joins them.
- **Unit prices are not always in cents.** `$1.06/oz` sat before a real total of
  `$8.48`, and the first-dollar-amount rule took the rate.
- **The savings line puts the discount first**: `Qty 1 | $1.00 | from savings | $6.97 |
  Was $7.97`. A bag of Fritos was recorded at 51 cents.

`tools/mocks/` holds a page for each, three built from text captured off the real site.
Run them before and after any change to the extractor:

```bash
npm i --no-save playwright && node tools/mocks/run.mjs
```

Playwright is deliberately not a dependency — it is heavier than this entire app.

When the real page fights back, get the raw text rather than guessing. This prints each
product's surrounding text with `|` between nodes, which is how the savings line was found:

```js
(() => { const txt = el => { const p=[]; const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
  let n; while(n=w.nextNode()){const t=(n.nodeValue||'').trim(); if(t)p.push(t);} return p.join(' | '); };
  [...document.querySelectorAll('a[href*="/ip/"]')].slice(0,4).forEach(a => {
    let el=a, box=a; for(let i=0;i<8&&el.parentElement;i++){ el=el.parentElement;
      const ids=new Set([...el.querySelectorAll('a[href*="/ip/"]')].map(x=>x.href));
      if(ids.size>1) break; box=el; }
    console.log('=== '+(a.textContent||'').trim().slice(0,45)); console.log(txt(box).slice(0,320)); });
})()
```

## Failure modes that look like success

The importer used to accept a CSV with unrecognised headers, match nothing, and print
`Imported: 0 new orders` with exit code 0. It now refuses the file and names the columns
it found against the ones it needs. Keep that property: **anything that imports nothing
must say so loudly.** `tools/walmart-export.js` and `src/import-csv.js` agree on a column
list, and a test pins that contract — they drift silently otherwise.

## What the app now does with all of the above

The lessons above are built in, not just written down:

- **Spending → Add to history** uploads a CSV from the phone. `POST /api/import`
  existed from the start but nothing called it, so feeding the app meant a terminal.
- **"not food"** on each spending row reaches `PATCH /api/items/:id/grocery`, which the
  README documented as the fix but no UI could reach. `/api/trends/summary` returns the
  ids behind each grouped name for this.
- **Empty screens say which kind of empty they are** — nothing imported at all, versus
  not enough history yet — using `GET /api/stats`. Without that, day one looks broken.
- The importer's refusal message is rendered in full, so a bad CSV tells you which
  columns it found and which it needed, on the phone.

## State as of this writing

- `main` is the app as originally written.
- Branch `claude/new-session-mvv33m` (PR #1) adds the test suite, three bug fixes, the
  Walmart product links, and the extractor.
- **Not deployed.** No Railway project, no database, nothing imported. One real order
  has been scraped and verified against its subtotal but not yet imported.
- Default branch is still the feature branch, because the repo was empty at first push.

### Next steps, in order

1. Merge PR #1; set `main` as the default branch in repo settings.
2. Railway: deploy the repo, add Postgres, set `INGEST_SECRET`, generate a domain,
   then `railway run npm run migrate`.
3. Import at least one order and confirm the Need tab and search work.
4. Add to Home Screen on each phone. The README is right that this matters more than
   anything else — in a browser tab nobody opens it.
5. Backfill more orders only if the Add and Spending tabs are actually wanted; see the
   thresholds above for how much history they need.

## Conventions

- ES modules, Node 20+, no build step, no framework, no TypeScript. Keep it that way —
  the point is that it stays readable and deployable by one person.
- Front end is three files in `public/`. No bundler; `app.js` is loaded as a module.
- Comments explain *why*, especially where a line encodes something learned the hard
  way. The SQL in `src/index.js` is commented this way; match it.
