/**
 * Walmart product names are catalog strings, not what people say out loud.
 * "Great Value 100% Whole Wheat Round Top Bread, 20 oz" -> "whole wheat bread"
 *
 * This is the cheap deterministic pass, applied at import time. It gets most
 * of the way there. Run `node src/rename-items.js` afterwards to have Claude
 * clean up whatever still reads like a catalog entry.
 */

const BRANDS = [
  'great value', 'marketside', 'freshness guaranteed', 'equate', 'parents choice',
  "parent's choice", 'sam s choice', "sam's choice", 'mainstays', 'ozark trail',
  'campbell s', "campbell's", 'kraft', 'oreo', 'doritos', 'lay s', "lay's",
  'pepsi', 'coca cola', 'coke', 'sprite', 'mountain dew', 'dr pepper',
  'lactaid', 'sargento', 'danimals', 'gogo squeez', 'gogo squeeze',
  'knorr', 'bob evans', 'pillsbury', 'lipton', 'pure leaf', 'middleswarth',
  'new york bakery', 'fresh step', 'tide', 'dawn', 'charmin', 'bounty',
  'general mills', 'kellogg s', "kellogg's", 'nabisco', 'hershey s', "hershey's"
];

const SIZE = /,?\s*\(?\d+(\.\d+)?\s?-?\s?(fl\.?\s?oz|oz|lb|lbs|g|kg|ml|l|ct|count|pk|pack|gal|gallon|qt|pt|sq\.?\s?ft|inch(es)?|["”])\b\.?\)?/gi;
const NOISE = /\b(made with no artificial flavors|no artificial flavors,? preservatives,? or dyes|naturally ripened|family size|big size|fridge pack|value pack|easy pour pouches|for easy dinner or dinner sides|ready to bake|fully cooked|lactose-?free|caffeine free|no sugar added)\b/gi;
// Kept out of NOISE: a trailing \b cannot match after `%`, so it would never
// fire in there. Only the literal 100% goes — "2%" is worth keeping on milk.
const HUNDRED = /\b100\s?%/g;

export function shortName(raw) {
  let s = String(raw)
    .replace(/[®™©​]/g, '')
    .replace(/&amp;/g, '&')
    .toLowerCase();

  // Everything after the first comma is usually packaging detail.
  const head = s.split(',')[0];
  s = head.length >= 8 ? head : s.replace(/,/g, ' ');

  s = s.replace(SIZE, ' ').replace(NOISE, ' ').replace(HUNDRED, ' ');

  for (const b of BRANDS) {
    const re = new RegExp(`(^|\\s)${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`, 'g');
    s = s.replace(re, ' ');
  }

  s = s
    .replace(/[^a-z0-9%&\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Don't return an empty or one-letter name — fall back to the original head,
  // cleaned the same way, so the symbols stripped above don't come back with it.
  if (s.length < 3) {
    s = String(raw)
      .replace(/[®™©\u200b]/g, '')
      .split(',')[0]
      .toLowerCase()
      .replace(/[^a-z0-9%&\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  // Last resort for a name that was nothing but symbols: something beats nothing.
  if (!s) s = String(raw).trim().toLowerCase();

  // Cap at six words; long tails are always packaging blurb.
  const words = s.split(' ');
  if (words.length > 6) s = words.slice(0, 6).join(' ');

  return s;
}
