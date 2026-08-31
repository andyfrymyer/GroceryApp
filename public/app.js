const $ = (s) => document.querySelector(s);
const api = (p, opts) => fetch(`/api${p}`, opts).then((r) => r.json());
const dollars = (n) => (n == null ? '' : `$${Number(n).toFixed(2)}`);

// Straight to the product Walmart already sold us, keyed on the catalog id the
// import captured. Entries typed by hand have no id yet, so they fall back to
// a search, which is still better than typing the name in again.
const walmartURL = (r) => (r.walmart_item_id
  ? `https://www.walmart.com/ip/${r.walmart_item_id}`
  : `https://www.walmart.com/search?q=${encodeURIComponent(r.name)}`);

let me = localStorage.getItem('me') || null;

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 1800);
}

/* --------------------------------------------------------- offline queue */

function enqueue(entry) {
  const q = JSON.parse(localStorage.getItem('queue') || '[]');
  q.push(entry);
  localStorage.setItem('queue', JSON.stringify(q));
}

async function flushQueue() {
  const q = JSON.parse(localStorage.getItem('queue') || '[]');
  if (!q.length) return;
  localStorage.setItem('queue', '[]');
  for (const entry of q) {
    try {
      await api('/list', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(entry)
      });
    } catch {
      enqueue(entry);
    }
  }
}

/* ------------------------------------------------------------------- who */

async function loadPeople() {
  const people = await api('/people').catch(() => []);
  const box = $('#who-list');
  box.innerHTML = '';
  people.forEach((p) => {
    const b = document.createElement('button');
    b.textContent = p.name;
    b.onclick = () => setMe(p.name);
    box.append(b);
  });
}

function setMe(name) {
  me = name;
  localStorage.setItem('me', name);
  $('#whoami').textContent = name;
  $('#who-dialog').close();
}

$('#whoami').onclick = async () => { await loadPeople(); $('#who-dialog').showModal(); };

$('#new-person-go').onclick = async () => {
  const name = $('#new-person').value.trim();
  if (!name) return;
  await api('/people', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name })
  });
  $('#new-person').value = '';
  setMe(name);
};

/* ------------------------------------------------------------------ tabs */

document.querySelectorAll('.tab').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('is-on'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('is-on'));
    tab.classList.add('is-on');
    $(`#view-${tab.dataset.view}`).classList.add('is-on');
    ({ add: loadPicks, trends: () => { loadTrends(); showHeld(); }, list: loadList }[tab.dataset.view] || (() => {}))();
  };
});

/* ------------------------------------------------------------------ list */

async function loadList() {
  const rows = await api('/list').catch(() => []);
  const ul = $('#list');
  ul.innerHTML = '';
  $('#list-empty').hidden = rows.length > 0;

  rows.forEach((r) => {
    const li = document.createElement('li');
    li.className = 'row';

    const check = document.createElement('button');
    check.className = 'check';
    check.setAttribute('aria-label', `Mark ${r.name} bought`);
    check.onclick = async () => {
      li.classList.add('done');
      await api(`/list/${r.id}/bought`, { method: 'POST' });
      setTimeout(loadList, 400);
    };

    const body = document.createElement('div');
    body.className = 'row-body';
    body.innerHTML = '<div class="row-name"></div><div class="row-meta"></div>';

    const link = document.createElement('a');
    link.href = walmartURL(r);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = r.name;
    link.setAttribute('aria-label',
      r.walmart_item_id ? `${r.name} — open on Walmart` : `Search Walmart for ${r.name}`);
    body.querySelector('.row-name').append(link);

    const bits = [];
    if (Number(r.qty) > 1) bits.push(`${r.qty}`);
    bits.push(r.requested_by);
    if (r.last_price) bits.push(`usually ${dollars(r.last_price)}`);
    if (r.note) bits.push(r.note);
    body.querySelector('.row-meta').textContent = bits.join(' \u00b7 ');

    const x = document.createElement('button');
    x.className = 'row-x';
    x.textContent = '\u00d7';
    x.setAttribute('aria-label', `Remove ${r.name}`);
    x.onclick = async () => { await api(`/list/${r.id}`, { method: 'DELETE' }); loadList(); };

    li.append(check, body, x);
    ul.append(li);
  });
}

/* ------------------------------------------------------------------- add */

async function add({ item_id, name }, tile) {
  if (!me) { await loadPeople(); $('#who-dialog').showModal(); return; }
  const payload = { item_id, name, requested_by: me, qty: 1 };
  if (tile) {
    tile.classList.add('sweep', 'added');
    setTimeout(() => tile.classList.remove('sweep'), 300);
  }
  try {
    await api('/list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    toast(`${name} added`);
  } catch {
    enqueue(payload);
    toast(`${name} saved \u2014 will sync`);
  }
}

function tile(it, flag) {
  const b = document.createElement('button');
  b.className = 'tile';
  b.title = it.full_name || it.short_name;
  b.innerHTML = '<div class="tile-name"></div><div class="tile-meta"></div>';
  b.querySelector('.tile-name').textContent = it.short_name;

  const meta = [];
  if (it.last_price) meta.push(dollars(it.last_price));
  if (it.days_since != null) meta.push(`${it.days_since}d ago`);
  b.querySelector('.tile-meta').textContent = meta.join(' \u00b7 ');

  if (flag && it.median_gap) {
    const f = document.createElement('span');
    f.className = 'flag';
    f.textContent = `you buy this every ~${it.median_gap}d`;
    b.append(f);
  }
  b.onclick = () => add({ item_id: it.id, name: it.short_name }, b);
  return b;
}

async function loadPicks() {
  const data = await api('/suggestions').catch(() => ({ due: [], regulars: [] }));

  $('#due-head').hidden = !data.due.length;
  $('#reg-head').hidden = !data.regulars.length;
  $('#due').replaceChildren(...data.due.map((it) => tile(it, true)));
  $('#regulars').replaceChildren(...data.regulars.map((it) => tile(it, false)));

  if (!data.due.length && !data.regulars.length) {
    // These grids look broken on day one, so say which kind of empty this is.
    // An item needs three purchases on different dates before it has a rhythm,
    // and history only ever arrives by import.
    const st = await api('/stats').catch(() => null);
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = !st || !st.purchases
      ? 'Nothing imported yet, so there is no way to know what you are running low on. Import a Walmart order under Spending → Add to history. The list and search work fine without it.'
      : `Not enough history yet — ${st.purchases} item${st.purchases === 1 ? '' : 's'} across ` +
        `${st.orders} order${st.orders === 1 ? '' : 's'}. Something appears here once you have bought it ` +
        'three times on different days. Search above finds anything you have ever bought.';
    $('#due').replaceChildren(p);
  }
}

/* ---------------------------------------------------------------- search */

let timer;
$('#freeform').addEventListener('input', (e) => {
  clearTimeout(timer);
  const q = e.target.value.trim();
  if (q.length < 2) return $('#matches').replaceChildren();
  timer = setTimeout(async () => {
    const hits = await api(`/search?q=${encodeURIComponent(q)}`).catch(() => []);
    $('#matches').replaceChildren(
      ...hits.map((h) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        const strong = document.createElement('b');
        strong.textContent = h.short_name;
        const span = document.createElement('span');
        span.textContent = h.last_price ? `  ${dollars(h.last_price)}` : '';
        b.append(strong, span);
        b.onclick = () => {
          $('#freeform').value = '';
          $('#matches').replaceChildren();
          add({ item_id: h.id, name: h.short_name });
        };
        li.append(b);
        return li;
      })
    );
  }, 180);
});

async function submitFreeform() {
  const input = $('#freeform');
  const name = input.value.trim();
  if (!name) return;
  input.value = '';
  $('#matches').replaceChildren();
  await add({ name });
}

$('#freeform-go').onclick = submitFreeform;
$('#freeform').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitFreeform(); });

/* ---------------------------------------------------------------- trends */

async function loadTrends() {
  const data = await api('/trends/summary').catch(() => null);
  if (!data) return;

  // A panel with a heading and nothing under it reads as broken. Each of these
  // needs a different amount of history, so each says which it is waiting for.
  const note = (sel, text) => {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = text;
    $(sel).replaceChildren(p);
  };
  if (!data.monthly.length) {
    note('#spark', 'Nothing imported yet — import a Walmart order below and the months fill in.');
    note('#top', '');
    note('#movers', '');
    $('#cats').replaceChildren();
    return;
  }
  if (!data.movers.length) {
    note('#movers', 'A price needs four purchases before a trend means anything. Keep importing orders.');
  }
  // One month against itself is a full-height bar carrying no information.
  // Say the number instead until there is something to compare it to.
  if (data.monthly.length < 2) {
    const m = data.monthly[0];
    note('#spark', `${m.month}: ${dollars(m.spend)} over ${m.orders} order${m.orders === 1 ? '' : 's'}. ` +
      'The shape appears once there are a few months to compare.');
  }

  const max = Math.max(...data.monthly.map((m) => Number(m.spend)), 1);
  if (data.monthly.length >= 2) $('#spark').replaceChildren(
    ...data.monthly.map((m) => {
      const d = document.createElement('div');
      d.style.height = `${Math.round((Number(m.spend) / max) * 100)}%`;
      d.title = `${m.month}: ${dollars(m.spend)} over ${m.orders} orders`;
      const s = document.createElement('span');
      s.textContent = m.month.slice(5);
      d.append(s);
      return d;
    })
  );

  $('#top').replaceChildren(
    ...data.top.map((t) => {
      const li = document.createElement('li');
      const b = document.createElement('b');
      b.textContent = t.short_name;
      const s = document.createElement('span');
      s.textContent = ` ${dollars(t.spend)} over ${t.trips} trips`;

      // Everything imports as a grocery on purpose, so the floor tiles and the
      // cat litter show up here until someone says otherwise. This is that.
      const no = document.createElement('button');
      no.className = 'demote';
      no.textContent = 'not food';
      no.title = `Keep ${t.short_name} out of the grocery numbers`;
      no.onclick = async () => {
        no.disabled = true;
        await Promise.all(String(t.ids || '').split(',').filter(Boolean).map((id) =>
          api(`/items/${id}/grocery`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ is_grocery: false })
          })));
        toast(`${t.short_name} left out of the food numbers`);
        loadTrends();
      };

      li.append(b, s, no);
      return li;
    })
  );

  $('#cats').replaceChildren(
    ...data.category.slice(0, 8).map((c) => {
      const li = document.createElement('li');
      li.innerHTML = '<span></span><span></span>';
      li.children[0].textContent = c.category;
      li.children[1].textContent = dollars(c.spend);
      return li;
    })
  );

  if (data.movers.length) $('#movers').replaceChildren(
    ...data.movers.map((m) => {
      const li = document.createElement('li');
      const a = document.createElement('span');
      a.textContent = m.short_name;
      const b = document.createElement('span');
      b.className = Number(m.pct) > 0 ? 'up' : 'down';
      b.textContent = `${Number(m.pct) > 0 ? '+' : ''}${m.pct}% \u00b7 ${dollars(m.now_price)}`;
      li.append(a, b);
      return li;
    })
  );
}

/* ---------------------------------------------------------------- import */
/*
 * Nothing in the app fed it before this: purchases only ever arrive through
 * POST /api/import, which meant a terminal every time. The key gates that
 * endpoint and is remembered per phone.
 */

async function showHeld() {
  const st = await api('/stats').catch(() => null);
  if (!st) return;
  $('#held').textContent = st.purchases
    ? `${st.purchases} line items across ${st.orders} order${st.orders === 1 ? '' : 's'}, ` +
      `${st.months} month${st.months === 1 ? '' : 's'}.`
    : 'Nothing imported yet.';
}

$('#ingest').value = localStorage.getItem('ingest') || '';
$('#ingest').addEventListener('change', (e) =>
  localStorage.setItem('ingest', e.target.value.trim()));

$('#csv').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  // Clear it straight away, not at the end: picking the same file twice fires
  // no change event, so an early return here would leave the picker dead until
  // you chose something else. Which is exactly what happens after the "enter a
  // key first" message, when the obvious next move is to pick that file again.
  e.target.value = '';

  const key = $('#ingest').value.trim();
  const out = $('#import-out');
  if (!key) {
    out.className = 'hint bad';
    out.textContent = 'Enter the import key first — it is the INGEST_SECRET set on the server.';
    return;
  }
  localStorage.setItem('ingest', key);

  out.className = 'hint';
  out.textContent = `Reading ${file.name}...`;
  const form = new FormData();
  form.append('file', file);

  try {
    const res = await fetch(`/api/import?key=${encodeURIComponent(key)}`,
      { method: 'POST', body: form });
    const body = await res.json();
    if (!res.ok) {
      out.className = 'hint bad';
      // The importer refuses a CSV whose headers it does not recognise, and
      // says which columns it wanted. That message is worth showing in full.
      out.textContent = res.status === 403
        ? 'That import key was rejected.'
        : (body.error || 'Import failed.');
      return;
    }
    const bits = [];
    if (body.orders) bits.push(`${body.orders} order${body.orders === 1 ? '' : 's'}`);
    if (body.items) bits.push(`${body.items} new product${body.items === 1 ? '' : 's'}`);
    if (body.purchases) bits.push(`${body.purchases} line item${body.purchases === 1 ? '' : 's'}`);
    if (body.itemsOnly) bits.push(`${body.itemsOnly} searchable product${body.itemsOnly === 1 ? '' : 's'}`);
    out.className = 'hint';
    out.textContent = bits.length
      ? `Imported ${bits.join(', ')}.` + (body.skipped ? ` ${body.skipped} row(s) skipped.` : '')
      : 'Nothing new — everything in that file was already imported.';
    showHeld();
    loadTrends();
  } catch {
    out.className = 'hint bad';
    out.textContent = 'Could not reach the server. Try again when you have signal.';
  }
});

/* ------------------------------------------------------------------ boot */

if (me) $('#whoami').textContent = me;
window.addEventListener('online', flushQueue);
flushQueue();
loadList();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
