/**
 * Regression pages for tools/walmart-export.js.
 *
 * Walmart cannot be tested against from CI, so these five pages stand in. Three
 * were built from text captured off the real site with a console probe, and
 * each one exists because it caught a bug that shipped:
 *
 *   order.html              a plain order — the happy path
 *   product-listing.html    "Buy it again" — products, no order, no prices
 *   glued-quantities.html   "Qty 1" beside a review count, which textContent
 *                           joins into "Qty 156"
 *   dollar-unit-price.html  "$1.06/oz" sitting before the real total "$8.48"
 *   savings-line.html       "Qty 1 | $1.00 | from savings | $6.97 | Was $7.97"
 *
 * Needs playwright, which is deliberately NOT a dependency of this app — it is
 * far heavier than everything else here combined:
 *
 *   npm i --no-save playwright && node tools/mocks/run.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const dir = path.dirname(fileURLToPath(import.meta.url));
const script = fs.readFileSync(path.join(dir, '..', 'walmart-export.js'), 'utf8');

// page, how to call grab(), and what every row must come back as.
const CASES = [
  ['order.html', {}, [
    ['Great Value 100% Whole Wheat Round Top Bread, 20 oz', '1', '1.97'],
    ['Great Value 2% Reduced Fat Milk, 1 Gallon', '2', '7.96'],
    ['Marketside Rotisserie Chicken', '1', '6.94']]],
  ['product-listing.html', { products: true }, [
    ['Great Value Large White Eggs, 18 Count', '1', ''],
    ['Jif Creamy Peanut Butter, 40 oz', '1', ''],
    ['Bounty Select-A-Size Paper Towels, 6 Double Rolls', '1', ''],
    ['Fresh Gala Apples, 3 lb Bag', '1', '']]],
  ['glued-quantities.html', {}, [
    ['SunChips 100% Whole Grain Black Bean Spicy Jalapeno', '1', '3.98'],
    ['Great Value Tomato Sauce, 8 oz Can', '1', '0.44'],
    ['Fresh Blueberries, 18 oz. Container', '2', '13.88']]],
  ['dollar-unit-price.html', {}, [
    ['Magic Spoon Peanut Butter Protein Granola Bag', '1', '8.48'],
    ['Fritos Regular Corn Chips, 9.25 oz', '1', '4.72'],
    ['Great Value Tomato Sauce, 8 oz Can', '1', '0.44']]],
  ['savings-line.html', {}, [
    ['Dove Original Antiperspirant Deodorant For Women, Original Clean 48 Hour, 2.6 oz', '2', '9.94'],
    ['Naturel Promise Fresh Dental Tooth Brushing Kit for Dogs & Cats, 2 oz', '1', '6.97'],
    ['Neosporin + Pain Relief Dual Action Topical Antibiotic Ointment, .5 oz', '1', '5.98'],
    ['Fritos Regular Corn Chips, 9.25 oz Single Bag', '1', '3.97']]]
];

const browser = await chromium.launch(
  process.env.CHROME ? { executablePath: process.env.CHROME } : {});
let failures = 0;

for (const [file, opts, expected] of CASES) {
  const html = fs.readFileSync(path.join(dir, file), 'utf8');
  const server = http.createServer((_q, s) => { s.setHeader('content-type', 'text/html'); s.end(html); });
  await new Promise((r) => server.listen(0, r));

  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(script);
  const rows = await page.evaluate((o) => {
    window.wm.reset(); window.wm.grab(o);
    return JSON.parse(localStorage.getItem('wm-rows') || '[]')
      .map((r) => [r.item_name, r.quantity, r.item_line_price]);
  }, opts);
  await page.close(); server.close();

  const got = JSON.stringify(rows), want = JSON.stringify(expected);
  if (got === want) console.log(`  ok   ${file}`);
  else {
    failures++;
    console.log(`  FAIL ${file}\n    expected ${want}\n    got      ${got}`);
  }
}

await browser.close();
console.log(failures ? `\n${failures} case(s) failed.` : '\nAll extractor cases pass.');
process.exit(failures ? 1 : 0);
