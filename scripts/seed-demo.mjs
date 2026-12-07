// Fills a running API with a made-up business, so there is something to look at.
//   node scripts/seed-demo.mjs                        (default http://127.0.0.1:3000)
//   node scripts/seed-demo.mjs http://127.0.0.1:3000
// It only uses the public API, so the same rules apply as for a person. For a local demo only: the sign-in below is
// public, never create it on a server that others can reach.
const base = `${(process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/$/, '')}/v1`;
const DEMO = { name: 'Dana Demo', email: 'demo@example.com', password: 'finance-books-demo' };

let token = '';
async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

token = (await call('POST', '/auth/register', DEMO)).accessToken;
const business = await call('POST', '/business-templates/online-shop/businesses', { name: 'Harbour Studio', currency: 'EUR' });
const id = business.id ?? business.businessId;

const tables = await call('GET', `/businesses/${id}/tables`);
const list = Array.isArray(tables) ? tables : tables.tables;
const orders = list.find((t) => t.name === 'Orders');
const field = Object.fromEntries(orders.fields.map((f) => [f.name, f.id]));

// [date, customer, items, subtotal, delivery, discount, payment, status, delivered on]
const ROWS = [
  ['2026-11-18', 'Northwind Cafe', 'Linen aprons x6', 180, 8, 0, 'Bank transfer', 'Delivered', '2026-11-21'],
  ['2026-11-22', 'Mira Holt', 'Table runner', 42, 6, 0, 'Card', 'Delivered', '2026-11-25'],
  ['2026-11-27', 'Juniper Books', 'Tote bags x40', 520, 14, 30, 'Bank transfer', 'Delivered', '2026-12-01'],
  ['2026-12-01', 'Ravi Patel', 'Cushion covers x2', 58, 6, 0, 'Card', 'Delivered', '2026-12-04'],
  ['2026-12-02', 'Old Mill Hotel', 'Napkin sets x25', 375, 12, 20, 'Bank transfer', 'Shipped', ''],
  ['2026-12-04', 'Nora Klein', 'Bed linen set', 129, 8, 10, 'Card', 'Confirmed', ''],
  ['2026-12-06', 'Fig and Salt', 'Kitchen towels x30', 240, 10, 0, 'Cash on Delivery', 'New', ''],
];
const NAMES = ['Order date', 'Customer', 'Items', 'Subtotal', 'Delivery', 'Discount', 'Payment', 'Status', 'Delivered on'];
for (const row of ROWS) {
  const values = {};
  NAMES.forEach((name, i) => {
    if (row[i] !== '') values[field[name]] = row[i];
  });
  await call('POST', `/businesses/${id}/tables/${orders.id}/rows`, { values });
}

const accounts = await call('GET', `/businesses/${id}/accounts`);
const accountId = (Array.isArray(accounts) ? accounts : accounts.accounts)[0].id;
for (const [date, memo, amount, type, counterparty] of [
  ['2026-11-03', 'Opening deposit', 2000, 'INCOME', 'Owner'],
  ['2026-11-05', 'Studio rent', 450, 'EXPENSE', 'Quay Estates'],
  ['2026-11-12', 'Linen fabric, 40 m', 312, 'EXPENSE', 'Weft Supply'],
  ['2026-12-03', 'Studio rent', 450, 'EXPENSE', 'Quay Estates'],
  ['2026-12-05', 'Packaging', 38.5, 'EXPENSE', 'Box and Co'],
]) {
  await call('POST', `/businesses/${id}/transactions`, { accountId, date, memo, amount, type, counterparty });
}

// a few earlier months, so the reports have something to compare
for (const [date, memo, amount, type, counterparty] of [
  ['2026-09-04', 'Studio rent', 450, 'EXPENSE', 'Quay Estates'],
  ['2026-09-16', 'Autumn market sales', 640, 'INCOME', 'Market stall'],
  ['2026-09-23', 'Linen fabric, 30 m', 234, 'EXPENSE', 'Weft Supply'],
  ['2026-10-05', 'Studio rent', 450, 'EXPENSE', 'Quay Estates'],
  ['2026-10-14', 'Shop order, Northwind Cafe', 920, 'INCOME', 'Northwind Cafe'],
  ['2026-10-28', 'Courier account', 86, 'EXPENSE', 'Quick Courier'],
]) {
  await call('POST', `/businesses/${id}/transactions`, { accountId, date, memo, amount, type, counterparty });
}

// what an invoice prints (every detail here is invented)
await call('PATCH', `/businesses/${id}`, {
  address: '12 Quay Street, 20457 Hamburg',
  contactEmail: 'hello@harbour.example',
  website: 'harbour.example',
  bankAccountName: 'Harbour Studio',
  bankAccountNumber: 'DEMO-0000-1234',
  defaultTerms: 'Payment within 14 days. Thank you for your order.',
});
for (const [client, address, issueDate, dueDate, status, items] of [
  ['Old Mill Hotel', '4 Mill Lane, Bremen', '2026-12-02', '2026-12-16', 'SENT', [['Linen napkin sets', 25, 15], ['Delivery', 1, 12]]],
  ['Juniper Books', '31 Garden Road, Lübeck', '2026-11-27', '2026-12-11', 'PAID', [['Printed tote bags', 40, 13], ['Delivery', 1, 14]]],
  ['Northwind Cafe', '8 Station Square, Kiel', '2026-11-18', '2026-12-02', 'PAID', [['Linen aprons', 6, 30], ['Delivery', 1, 8]]],
]) {
  const made = await call('POST', `/businesses/${id}/clients`, { name: client, address });
  const invoice = await call('POST', `/businesses/${id}/invoices`, {
    clientId: made.id,
    issueDate,
    dueDate,
    terms: 'Payment within 14 days. Thank you for your order.',
    items: items.map(([description, quantity, rate]) => ({ description, quantity, rate })),
  });
  // an invoice is sent before it can be paid
  for (const step of status === 'PAID' ? ['SENT', 'PAID'] : [status]) {
    await call('PATCH', `/businesses/${id}/invoices/${invoice.id}/status`, { status: step });
  }
}

// two more businesses, to show that one person can keep several
await call('POST', '/business-templates/freelancer/businesses', { name: 'Studio Services', currency: 'USD' });
await call('POST', '/business-templates/rental/businesses', { name: 'Linden Rooms', currency: 'EUR' });

console.log(`Demo ready: sign in as ${DEMO.email} (password in this script) and open "Harbour Studio".`);
