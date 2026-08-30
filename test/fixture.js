/**
 * Builds a Walmart-shaped CSV export in memory. Dates are relative to today so
 * the cadence maths in /api/suggestions (which compares against CURRENT_DATE)
 * stays meaningful whenever the suite runs.
 */
const HEADER = [
  'order_number', 'order_date', 'order_type', 'fulfillment', 'canceled',
  'item_name', 'walmart_item_id', 'quantity', 'item_line_price',
  'order_subtotal', 'order_savings', 'order_tax', 'driver_tip',
  'order_total', 'order_total_with_tip'
];

const daysAgo = (n) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

// [name, walmart id, qty, line price, days ago, canceled]
const LINES = [
  // Bought about weekly, last trip 8 days back: overdue, so it lands in "due".
  ['Great Value 2% Reduced Fat Milk, 1 Gallon', 101, 1, 3.24, 36, false],
  ['Great Value 2% Reduced Fat Milk, 1 Gallon', 101, 1, 3.34, 29, false],
  ['Great Value 2% Reduced Fat Milk, 1 Gallon', 101, 1, 3.48, 22, false],
  ['Great Value 2% Reduced Fat Milk, 1 Gallon', 101, 1, 3.72, 15, false],
  ['Great Value 2% Reduced Fat Milk, 1 Gallon', 101, 1, 3.98, 8, false],

  // Same weekly rhythm but bought yesterday, so it belongs in "regulars".
  ['Great Value 100% Whole Wheat Round Top Bread, 20 oz', 102, 1, 1.42, 22, false],
  ['Great Value 100% Whole Wheat Round Top Bread, 20 oz', 102, 1, 1.42, 15, false],
  ['Great Value 100% Whole Wheat Round Top Bread, 20 oz', 102, 1, 1.48, 8, false],
  ['Great Value 100% Whole Wheat Round Top Bread, 20 oz', 102, 1, 1.48, 1, false],

  // Quantity 2 at exactly double the qty-1 price: proves line_price is a line
  // total and that the generated unit_price divides it back out.
  ['Oreo Chocolate Sandwich Cookies, Family Size, 19.1 oz', 103, 1, 4.18, 30, false],
  ['Oreo Chocolate Sandwich Cookies, Family Size, 19.1 oz', 103, 2, 8.36, 10, false],

  // Dropped six months ago; more than three of its own cycles, so it must not
  // keep surfacing as "probably running low".
  ['Great Value Apple Juice, 96 fl oz', 104, 1, 2.98, 210, false],
  ['Great Value Apple Juice, 96 fl oz', 104, 1, 2.98, 203, false],
  ['Great Value Apple Juice, 96 fl oz', 104, 1, 3.12, 196, false],

  // Not food. Cheap keyword matching would also miss that the applesauce below
  // is food, which is the whole reason is_grocery is set per product.
  ['Mainstays Peel and Stick Floor Tile, 12 x 12 in, 20 ct', 105, 1, 258.44, 45, false],
  ['GoGo squeeZ Toy Story Applesauce Pouches, 3.2 oz, 12 ct', 106, 1, 6.98, 20, false],

  // Canceled lines stay in the table but out of every number.
  ['Marketside Rotisserie Chicken', 107, 1, 6.94, 12, true],

  // Third-party and in-store lines sometimes arrive with no product id.
  ['LOCAL FARM STAND EGGS', '', 1, 5.50, 5, false]
];

export function buildCSV() {
  const rows = [HEADER.join(',')];
  LINES.forEach(([name, id, qty, price, ago, canceled], i) => {
    // Same-day lines share an order, which is how real exports look.
    const order = `ORD-${daysAgo(ago).replace(/-/g, '')}`;
    rows.push([
      order, daysAgo(ago), 'delivery', 'Delivered', canceled,
      name, id, qty, `$${price.toFixed(2)}`,
      '', '', '', '', '', ''
    ].map(cell).join(','));
  });
  return rows.join('\n') + '\n';
}

export { daysAgo };
