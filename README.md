# The List

A household grocery list with purchase history and spending trends. Anyone in the
house opens one URL, taps their name once, and adds things. No accounts, no
passwords, no app store.

Stack is deliberately the same shape as the practice tracker: Node + Postgres on
Railway, vanilla PWA front end, GitHub push to deploy. No build step.

---

## 1. Deploy

```bash
git init && git add . && git commit -m "initial"
gh repo create house-grocery --private --source=. --push
```

In Railway:

1. New Project → Deploy from GitHub repo → pick `house-grocery`
2. Add a **Postgres** database to the same project. `DATABASE_URL` is injected automatically.
3. Set variables:
   - `INGEST_SECRET` — any long random string
   - `ANTHROPIC_API_KEY` — optional, see "Item names" below
4. Generate a domain under Settings → Networking.
5. Run the schema once:
   ```bash
   railway run npm run migrate
   ```

Then open the domain on every phone in the house and use **Share → Add to Home
Screen**. This step matters more than anything else in this document. If it lives
in a browser tab nobody will open it.

---

## 2. Loading purchase history

Walmart's order-history CSV export is far better than parsing receipt emails:
it has one row per line item with a stable `walmart_item_id`, so no fuzzy name
matching is needed to know that two rows are the same product.

```bash
railway run node src/import-csv.js walmart-orders.csv
railway run node src/rename-items.js      # optional, needs ANTHROPIC_API_KEY
```

### If there is no export to download

Walmart does not always offer the order history as a file. `tools/walmart-export.js`
builds one from the order pages you can already see:

1. Open **one order's detail page**, signed in. Order number and date belong to the
   order rather than the line item, so one order at a time keeps them straight.
2. DevTools (F12) → Console → paste the whole file → Enter.
3. `wm.grab()` — it prints what it found. Correct it if the detection missed:
   `wm.grab({ order: '200012345678', date: '2026-08-15' })`
4. Repeat across orders; rows accumulate in `localStorage`.
5. `wm.save()` downloads `walmart-orders.csv`, ready for the importer above.
   `wm.status()` reports what is collected, `wm.debug()` dumps what the page looks
   like when a grab comes back empty.

It reads the catalog id out of each product link, which is the one field the order
page never shows and the whole schema keys on.

**To make everything you have ever bought searchable** without visiting every order,
open a page that lists your purchases — "Buy it again", purchase history — and run
`wm.grab({ products: true })`, paging through. Those import as products with no order
attached: findable in search, carrying no price or purchase date until an order for
them is imported. That is enough because `/api/search` reads `items`, joining
`purchases` only to decorate a hit with its last price, and sorting those `NULLS LAST`.

A CSV whose headers the importer does not recognise is now refused outright, naming
what it found and what it needed. It used to parse cleanly, match nothing, and report
success. Line items with neither a price nor a
quantity are ignored, since that is what a recommendation carousel looks like.

Walmart's markup will change eventually. When it does, `wm.debug()` prints what the
script sees, which is usually enough to spot what moved.

Or upload from your phone:

```
POST /api/import?key=YOUR_INGEST_SECRET   (multipart form field: file)
```

The import is idempotent — orders and line items are keyed on
`(order_number, item_id)`, so re-running the same file, or a fresh export that
overlaps the last one, inserts only what's new. Pull a new export whenever you
want the app caught up.

### About the price column

`item_line_price` is the **line total**, not the unit price. Verified against 33
products that appear in the history at both quantity 1 and quantity 2: the
qty-2 figure is exactly double the qty-1 figure. `purchases.unit_price` is a
generated column that divides it out.

### Groceries only

About 20% of the spend in a year of orders is not food — floor tiles, pajamas,
plush toys, cat litter, ibuprofen. `items.is_grocery` separates them, and the
Need list, the quick-add grids and every spending number use groceries only.
Search still finds everything, just ranked below the food.

The flag is set by `src/rename-items.js`, which asks Claude per product rather
than keyword-matching the name — a keyword sweep flags "GoGo squeeZ Toy Story
Applesauce" as a toy. New products default to `true`, so the failure mode is a
stray non-grocery showing up in your numbers, not food quietly vanishing from
the list. Fix one with:

```
PATCH /api/items/:id/grocery   {"is_grocery": false}
```

Pass `?all=1` to `/api/trends/summary` to see everything including merchandise.

### If you want it automatic later

Hotmail/Outlook.com no longer accepts a plain username and password over IMAP —
Microsoft has been retiring Basic Auth for IMAP/POP/SMTP, so polling the mailbox
means an Azure app registration and OAuth refresh tokens. Not worth it for a
grocery list. If manual CSV imports get annoying, the cheap version is an Outlook
rule that forwards Walmart mail to an inbound-email webhook (Mailgun, Postmark,
CloudMailin all have free tiers). But the CSV has better data than the emails do,
so try living with the manual import first.

## 3. Item names

Receipts say `GREAT VALUE 2% REDUCED FAT MILK 1 GAL`. Your family says `milk`.
Without a mapping layer the trends are meaningless, because every size and
repackaging becomes a new product.

Two passes handle this:

1. `src/shorten.js` runs at import time — strips sizes, packaging blurb, and
   store brands. Free, deterministic, gets maybe 70% of the way there.
2. `src/rename-items.js` is a one-time batch pass that sends 40 products per
   API call to Claude for the rest. About a dozen calls for a year of history,
   and only new products afterwards.

Without `ANTHROPIC_API_KEY` the app still works; names just stay at the
deterministic version, which is usable but wordy.

---

## 4. What the family sees

- **Need** — the open list. One tap on the box marks something bought. Tapping the
  name opens that product on Walmart: imported items link straight to the exact
  product by `walmart_item_id`, and anything typed by hand falls back to a search
  until a purchase links it up.
- **Add** — search first, then two grids: things you're probably running low on
  (based on each item's own median gap between purchases) and things you buy
  regularly that aren't due yet. Search covers the full history, which matters
  because most of what goes in the cart is not a regular.
- **Spending** — monthly totals, what the money actually goes to, and which
  prices have moved. Also where history gets fed in: **Add to history** takes a
  Walmart CSV straight from the phone, so keeping the app fed never needs a
  terminal. It asks once for the `INGEST_SECRET` and remembers it per phone.
  Each row in the spending list carries a **not food** button, which is the
  in-app version of `PATCH /api/items/:id/grocery` — the fix for the floor tile
  that lands in your grocery numbers because everything imports as a grocery.

Each of those screens says which kind of empty it is when it has nothing to show:
nothing imported at all, or not enough history yet. The Add grids need an item
bought three times on different days before it has a rhythm, and price movers
need four purchases, so a single imported order legitimately fills neither.

Adds made without signal are queued in the browser and flush when it reconnects,
so a request made in the basement doesn't silently vanish.

---

## Tests

```bash
npm test
```

Runs the whole app against an in-process Postgres ([pglite](https://github.com/electric-sql/pglite)),
so there is no database to set up and nothing to clean up afterwards. It applies
the real `db/schema.sql`, imports a Walmart-shaped CSV whose dates are relative
to today, and drives every endpoint the front end calls — including the parts
that are easy to get quietly wrong: that re-importing is idempotent, that
`unit_price` divides the line total back out, that an abandoned product stops
being suggested, and that demoting a product removes it from the spending
numbers.

---

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/list` | Open list entries |
| POST | `/api/list` | Add `{name, requested_by, qty, note}` |
| POST | `/api/list/:id/bought` | Check off |
| DELETE | `/api/list/:id` | Remove |
| GET | `/api/suggestions` | Due-to-rebuy and regulars grids |
| GET | `/api/search?q=` | Autocomplete |
| GET | `/api/trends/summary` | Monthly spend, top items, price movers |
| GET | `/api/trends/item/:id` | Price history for one product |
| PATCH | `/api/items/:id/grocery` | Flag a product in or out of the food numbers |
| GET | `/api/people` | Names to pick from |
| POST | `/api/people` | Add `{name}` |
| POST | `/api/import?key=` | Upload a Walmart CSV export |
| GET | `/api/stats` | Counts behind the empty states: items, orders, purchases, months |
