/**
 * Walmart order history -> a CSV that src/import-csv.js accepts.
 *
 * Walmart has no export button, and the order pages do not show the catalog id
 * that this app keys everything on. The id is there, though — it is the last
 * number in each product link — which is the one thing scraping gets you that
 * reading the page never could.
 *
 * HOW TO USE
 *   1. Open ONE order's detail page while logged in. Order number and date live
 *      on the order, not the line item, so one order at a time keeps them right.
 *   2. Open DevTools (F12) -> Console. Paste this whole file, press Enter.
 *   3. Run:  wm.grab()
 *      It prints what it found. If the order number or date came out wrong:
 *          wm.grab({ order: '200012345678', date: '2026-08-15' })
*   4. Repeat for every order you want. Rows accumulate across pages.
 *   5. When done:  wm.save()      downloads walmart-orders.csv
 *      or          wm.copy()      copies it (then paste into a file)
 *
 *   TO MAKE EVERYTHING YOU HAVE EVER BOUGHT SEARCHABLE, without visiting every
 *   order: open a page that lists things you have purchased ("Buy it again",
 *   purchase history), then run
 *       wm.grab({ products: true })
 *   and page through. Those import as searchable products carrying no price or
 *   purchase date, which is all /api/search needs.
 *
 *   wm.status()  what is collected so far
 *   wm.debug()   dump what the page looks like, when grab() finds nothing
 *   wm.reset()   throw it all away and start over
 *
 * Nothing is sent anywhere. Rows sit in this browser's localStorage until you
 * save them.
 */
(() => {
  const KEY = 'wm-rows';

  // Exactly the columns src/import-csv.js reads. Order matters only for looks.
  const COLUMNS = [
    'order_number', 'order_date', 'order_type', 'fulfillment', 'canceled',
    'item_name', 'walmart_item_id', 'quantity', 'item_line_price',
    'order_subtotal', 'order_savings', 'order_tax', 'driver_tip',
    'order_total', 'order_total_with_tip'
  ];

  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
  const store = (rows) => { try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch (e) {
    console.warn('Could not save to localStorage; rows only live in this tab.', e); } };

  const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];

  // -> YYYY-MM-DD, which is what the orders.order_date column wants.
  function normalizeDate(text) {
    if (!text) return null;
    const s = String(text).trim();

    let m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;

    // Aug 15, 2026 / August 15 2026
    m = s.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/);
    if (m) {
      const mon = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
      if (mon >= 0) return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }
    // 8/15/2026
    m = s.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
    if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;

    // Aug 15 with no year: assume the most recent one that is not in the future.
    m = s.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2})\b/);
    if (m) {
      const mon = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
      if (mon >= 0) {
        const now = new Date();
        let year = now.getFullYear();
        if (new Date(year, mon, +m[2]) > now) year--;
        return `${year}-${String(mon + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
      }
    }
    return null;
  }

  // The catalog id is the last number in the product path:
  //   /ip/Great-Value-Whole-Wheat-Bread-20-oz/10315643  ->  10315643
  function itemIdFrom(href) {
    try {
      const path = new URL(href, location.origin).pathname;
      const nums = path.match(/\d{4,}/g);
      return nums ? nums[nums.length - 1] : null;
    } catch { return null; }
  }

  // textContent glues adjacent nodes together with no separator, so a "Qty 1"
  // sitting beside a review count reads as "Qty 156" — a real quantity of one
  // becoming a hundred and fifty six. innerText does not save you either: it
  // only breaks on block boundaries, and these are inline spans. So walk the
  // text nodes and join them explicitly.
  const textOf = (el) => {
    try {
      const parts = [];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walk.nextNode())) {
        const t = (n.nodeValue || '').trim();
        if (t) parts.push(t);
      }
      return parts.join(' ');
    } catch { return el.textContent || ''; }
  };

  // Walmart shows a per-unit price next to the line total, and not always in
  // cents: "$1.06/oz" beside a real total of "$8.48". Taking the first dollar
  // amount therefore recorded the unit price as the line total, which is the
  // one number this whole app is built on. Skip anything with a /unit suffix.
  const UNIT = /^\s*\/\s*(?:fl\s*)?(?:oz|ounce|lb|lbs|ea|each|ct|count|gal|qt|pt|l|ml|g|kg|sq\.?\s*ft|in)\b/i;
  // A discounted line reads "Qty 1  $1.00  from savings  $6.97  Was $7.97":
  // the amount saved comes FIRST, so the naive first-dollar-amount rule bought
  // a bag of Fritos for 51 cents. The paid price is the one that is neither a
  // per-unit rate, nor the saving, nor the struck-through "Was".
  const SAVING = /^\s*(?:\|\s*)?(?:from\s+savings|off\b|savings\b)/i;
  const WAS = /\bwas\s*(?:\|\s*)?$/i;
  const priceIn = (text) => {
    const t = text || '';
    const re = /\$\s?(\d[\d,]*\.\d{2})/g;
    let m;
    while ((m = re.exec(t)) !== null) {
      const after = t.slice(m.index + m[0].length);
      const before = t.slice(0, m.index);
      if (UNIT.test(after)) continue;     // $1.91/oz  — a rate, not a total
      if (SAVING.test(after)) continue;   // $1.00 from savings — what you saved
      if (WAS.test(before)) continue;     // Was $7.97 — the price before the cut
      return m[1].replace(/,/g, '');
    }
    return null;
  };
  // Returns null when the page never said a quantity, which is one of the two
  // signals that separate a purchased line from a recommended product.
  const qtyIn = (text) => {
    // Bounded to three digits and refusing a trailing digit, so any glue that
    // survives innerText cannot silently turn 1 into 156.
    const m = (text || '').match(/\bQty\s*:?\s*(\d{1,3})(?!\d)/i)
           || (text || '').match(/\bQuantity\s*:?\s*(\d{1,3})(?!\d)/i);
    return m ? m[1] : null;
  };

  const idsIn = (el) => new Set([...el.querySelectorAll('a[href*="/ip/"]')]
    .map((a) => itemIdFrom(a.getAttribute('href'))).filter(Boolean));

  // Climb to the smallest ancestor that holds a price and only ONE product, so
  // a neighbouring item's price cannot bleed in. Counting distinct ids rather
  // than links matters: a row usually links the same product twice, once from
  // the thumbnail and once from the name, and the price sits outside both.
  // Walmart's class names are hashed and change, so structure beats selectors.
  function rowBoxFor(link) {
    let el = link, best = null;
    for (let i = 0; i < 8 && el && el.parentElement; i++) {
      el = el.parentElement;
      if (idsIn(el).size > 1) break;
      best = el;
      // Stop on a real line total, not merely on any dollar sign: a box holding
      // just "$1.06/oz" would otherwise end the climb one level short of the
      // total sitting in the next sibling.
      if (priceIn(textOf(el))) break;
    }
    return best || link.parentElement || link;
  }


  function detectOrderNumber() {
    const body = document.body.innerText || '';
    let m = body.match(/order\s*#?\s*:?\s*([\d][\d-]{8,})/i);
    if (m) return m[1].replace(/-/g, '');
    m = body.match(/\b(\d{12,})\b/);          // Walmart order numbers are long
    return m ? m[1] : null;
  }

  function detectOrderDate() {
    const body = document.body.innerText || '';
    for (const re of [/(?:ordered|placed|order date)[^\n]{0,40}/i, /[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}/, /\b\d{1,2}\/\d{1,2}\/\d{4}\b/]) {
      const m = body.match(re);
      const d = m && normalizeDate(m[0]);
      if (d) return d;
    }
    return null;
  }

  /**
   * grab()          an order page: full line items, with order number and date
   * grab({products:true})   any page listing things you have bought ("Buy it
   *                 again", purchase history). No order, no price, no date —
   *                 just the product and its catalog id, which is all search
   *                 needs. Use it to make everything you have ever bought
   *                 findable without visiting every order page.
   */
  function grab(opts = {}) {
    const products = opts.products === true;
    const order = products ? '' : (opts.order || detectOrderNumber());
    const date = products ? '' : (normalizeDate(opts.date) || detectOrderDate());

    const links = [...document.querySelectorAll('a[href*="/ip/"]')];
    if (!links.length) {
      console.error('No product links found. Are you on an order detail page and signed in?');
      console.error('Run wm.debug() and send me what it prints.');
      return;
    }

    const found = new Map();   // keyed on item id, so the image and text links to
    const rejected = [];       // the same product collapse into one row
    for (const a of links) {
      const id = itemIdFrom(a.getAttribute('href'));
      if (!id) continue;
      const box = rowBoxFor(a);
      const text = textOf(box);
      const name = (a.textContent || '').trim() || (box.querySelector('span,h3,h2')?.textContent || '').trim();
      if (!name) continue;
      const cand = { id, name, price: priceIn(text), qty: qtyIn(text) };
      // Carousels ("You might also like") link to /ip/ as well. On an order page
      // anything with neither a price nor a quantity was not in the order. A
      // product listing has neither by nature, so the test cannot apply there.
      if (!products && !cand.price && !cand.qty) { rejected.push(name); continue; }
      const prev = found.get(id);
      if (!prev || (!prev.price && cand.price) || cand.name.length > prev.name.length) found.set(id, cand);
    }

    if (!found.size) {
      console.error('Found product links but could not read any names. Run wm.debug().');
      return;
    }

    const rows = load();
    const before = rows.length;
    let skipped = 0;
    for (const it of found.values()) {
      // In products mode one row per product is enough; an order page may later
      // add the same product again with a real order attached, which is fine.
      const dupe = products
        ? rows.some((r) => !r.order_number && r.walmart_item_id === it.id)
        : rows.some((r) => r.order_number === order && r.walmart_item_id === it.id);
      if (dupe) { skipped++; continue; }
      rows.push({
        order_number: order || '', order_date: date || '',
        order_type: '', fulfillment: '', canceled: 'false',
        item_name: it.name, walmart_item_id: it.id,
        quantity: it.qty || '1', item_line_price: it.price || '',
        order_subtotal: '', order_savings: '', order_tax: '',
        driver_tip: '', order_total: '', order_total_with_tip: ''
      });
    }
    store(rows);

    console.log(`%cGrabbed ${rows.length - before} ${products ? 'product(s)' : 'line item(s)'}` + (skipped ? ` (${skipped} already had)` : ''),
      'color:#1f6f45;font-weight:bold');
    if (products) {
      console.log('   products mode — no order number or date wanted');
    } else {
      console.log(`   order_number: ${order || '(MISSING — rerun with { order: "..." })'}`);
      console.log(`   order_date:   ${date || '(MISSING — rerun with { date: "YYYY-MM-DD" })'}`);
    }
    console.table([...found.values()].map((f) => ({ name: f.name.slice(0, 48), id: f.id, qty: f.qty || '1', price: f.price })));
    if (rejected.length) console.log(`   ignored ${rejected.length} link(s) with no price or qty (recommendations, ads): ${rejected.slice(0, 3).join(', ')}`);
    // A product listing has no prices by design, so only flag this on an order.
    const noPrice = products ? 0 : [...found.values()].filter((f) => !f.price).length;
    if (noPrice) console.warn(`   ${noPrice} item(s) had no price — spending totals will be short for those.`);
    // Nobody buys 20 of one grocery. A number that high is a parse artefact
    // far more often than a real order, so say so rather than importing it quietly.
    const odd = [...found.values()].filter((f) => Number(f.qty) > 20);
    if (odd.length) console.warn(`   ${odd.length} item(s) show an implausible quantity — check the table above: ` +
      odd.map((f) => `${f.name.slice(0, 24)} x${f.qty}`).join(', '));
    console.log(`   ${rows.length} row(s) collected so far. wm.save() when you are done.`);
    if (products) {
      console.log('   products mode: these import as searchable products with no price or date.');
    } else if (!order || !date) {
      console.warn('   Missing an order number or date. Rerun with { order: "...", date: "YYYY-MM-DD" },');
      console.warn('   or use wm.grab({ products: true }) to keep them as searchable products.');
    }
  }

  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

  function csv() {
    const rows = load();
    return [COLUMNS.join(',')]
      .concat(rows.map((r) => COLUMNS.map((c) => esc(r[c] ?? '')).join(',')))
      .join('\n') + '\n';
  }

  function save() {
    const rows = load();
    if (!rows.length) return console.error('Nothing collected yet.');
    const blob = new Blob([csv()], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'walmart-orders.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    console.log(`Saved walmart-orders.csv — ${rows.length} line items.`);
    console.log('If no download appeared, use wm.copy() instead.');
  }

  function copy() {
    const text = csv();
    if (typeof window.copy === 'function') { window.copy(text); console.log('Copied to clipboard.'); }
    else { console.log(text); console.log('Select the text above and copy it.'); }
  }

  function status() {
    const rows = load();
    const orders = new Set(rows.map((r) => r.order_number));
    console.log(`${rows.length} line items across ${orders.size} order(s).`);
    const bad = rows.filter((r) => !r.order_number || !r.order_date).length;
    if (bad) console.warn(`${bad} row(s) missing an order number or date — those will be skipped on import.`);
    return { rows: rows.length, orders: orders.size, incomplete: bad };
  }

  function debug() {
    const links = [...document.querySelectorAll('a[href*="/ip/"]')];
    console.log('product links on page:', links.length);
    links.slice(0, 3).forEach((a, i) => {
      const box = rowBoxFor(a);
      console.log(`--- link ${i + 1} ---`);
      console.log('  href:', a.getAttribute('href'));
      console.log('  id  :', itemIdFrom(a.getAttribute('href')));
      console.log('  text:', JSON.stringify((a.textContent || '').trim().slice(0, 80)));
      console.log('  box :', JSON.stringify(textOf(box).trim().replace(/\s+/g, ' ').slice(0, 200)));
    });
    console.log('detected order number:', detectOrderNumber());
    console.log('detected order date  :', detectOrderDate());
  }

  window.wm = { grab, csv, save, copy, status, debug, reset: () => { store([]); console.log('Cleared.'); } };
  console.log('%cReady. Run wm.grab() on an order page.', 'color:#1f6f45;font-weight:bold');
})();
