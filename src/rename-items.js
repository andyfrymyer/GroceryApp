/**
 * One-time (and after each import) pass: turn catalog names into the words your
 * family would actually say. Batched 40 at a time, so ~460 products costs about
 * a dozen API calls total.
 *
 *   node src/rename-items.js          # only items still on the raw fallback
 *   node src/rename-items.js --all    # redo everything
 */
import { pool, query } from './db.js';

const CATEGORIES = [
  'produce', 'meat', 'dairy', 'bakery', 'frozen', 'pantry', 'snacks',
  'drinks', 'household', 'personal care', 'baby', 'pet', 'other'
];

async function rename(batch) {
  const prompt = `Here are product names from a family's grocery receipts. For each,
give the short name a person would write on a paper list, a category, and
whether it is a grocery item.

Rules:
- Two or three words, lowercase. "wheat bread", not "100% whole wheat round top bread".
- Keep a brand only when the family clearly buys that brand specifically
  (oreos, doritos, middleswarth chips). Drop store brands like Great Value.
- Keep the distinguishing detail when two products would otherwise collide:
  "cheddar broccoli pasta sides" vs "chicken pasta sides".
- Category must be one of: ${CATEGORIES.join(', ')}
- "grocery" is true for anything edible or drinkable, including snacks, candy
  and soda. It is false for toys, clothing, gifts, decorations, medicine,
  toiletries, cleaning supplies, paper goods, pet supplies and general
  merchandise. Judge the actual product, not words in its name: a
  "Toy Story" applesauce pouch is a grocery item.

Products:
${batch.map((b, i) => `${i + 1}. ${b.full_name}`).join('\n')}

Respond with a JSON array of ${batch.length} objects in the same order, no
markdown fence: [{"short":"...","category":"...","grocery":true}]`;

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 4000,
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const data = await res.json();
  const text = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .replace(/```json|```/g, '')
    .trim();
  return JSON.parse(text);
}

const all = process.argv.includes('--all');
const { rows } = await query(
  `SELECT id, full_name FROM items
    ${all ? '' : "WHERE category = 'other'"}
    ORDER BY id`
);

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY not set — skipping. Names stay as the deterministic version.');
  process.exit(0);
}

console.log(`Renaming ${rows.length} products...`);
let done = 0;

for (let i = 0; i < rows.length; i += 40) {
  const batch = rows.slice(i, i + 40);
  try {
    const out = await rename(batch);
    for (let j = 0; j < batch.length; j++) {
      const r = out[j];
      if (!r?.short) continue;
      await query(
        `UPDATE items SET short_name = $1, category = $2, is_grocery = $3
         WHERE id = $4`,
        [
          String(r.short).toLowerCase().trim(),
          CATEGORIES.includes(r.category) ? r.category : 'other',
          r.grocery !== false,
          batch[j].id
        ]
      );
      done++;
    }
    console.log(`  ${done}/${rows.length}`);
  } catch (err) {
    console.error(`  batch at ${i} failed: ${err.message} — leaving those as-is`);
  }
}

console.log(`Renamed ${done} products.`);
await pool.end();
