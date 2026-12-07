import type { FnKind } from './fn-kinds.js';

// Saved table designs. After a template is applied its tables are ordinary tables: the owner can
// rename, add and delete columns, change formulas and rules freely. Columns refer to each other
// by NAME here (the ids only exist once the tables are made).

export type FieldDef =
  | { name: string; type: 'TEXT' | 'NUMBER' | 'MONEY' | 'DATE' | 'TICK' }
  | { name: string; type: 'CHOICE'; options: string[] }
  | { name: string; type: 'AUTO'; prefix: string }
  | { name: string; type: 'LINK'; to: string; multiple?: boolean }
  | { name: string; type: 'LOOKUP'; link: string; field: string }
  | { name: string; type: 'ROLLUP'; from: string; via: string; field: string; how: 'sum' | 'count' | 'avg' | 'min' | 'max' }
  | { name: string; type: 'FORMULA'; formula: string };

export interface RuleDef {
  amount: string;
  date?: string;
  direction: 'IN' | 'OUT';
  when: { field: string; op: 'eq' | 'ne' | 'in' | 'notempty'; value?: string | string[] }[];
  description?: string;
}

export interface TableDef {
  name: string;
  color: string;
  fields: FieldDef[];
  // function rows under the table: label → column → what it shows
  fnRows?: { label: string; cells: Record<string, { fn: FnKind; formula?: string }> }[];
  views?: { name: string; filters: { field: string; op: 'eq' | 'ne' | 'in' | 'nin' | 'notempty' | 'empty'; value?: string | string[] }[] }[];
  rule?: RuleDef;
  // rows that make the table usable at once
  rows?: Record<string, string>[];
}

export interface TemplateDef {
  key: string;
  name: string;
  description: string;
  tables: TableDef[];
}

const PARTNERS: TableDef = {
  name: 'Partners',
  color: '#8b5cf6',
  fields: [
    { name: 'Name', type: 'TEXT' },
    { name: 'Paid so far', type: 'ROLLUP', from: 'Costs', via: 'Paid by', field: 'Total', how: 'sum' },
    { name: 'Share %', type: 'FORMULA', formula: 'ROUND(IF(SUM(Partners[Paid so far]) = 0, 0, {Paid so far} / SUM(Partners[Paid so far]) * 100), 1)' },
  ],
  fnRows: [{ label: 'Total', cells: { 'Paid so far': { fn: 'sum' } } }],
  rows: [{ Name: 'Business money' }],
};

export const TEMPLATES: TemplateDef[] = [
  {
    key: 'orders',
    name: 'Orders',
    description: 'Customers, items, status and total. Delivered orders post to the Cash book.',
    tables: [
      {
        name: 'Orders',
        color: '#0e9f6e',
        fields: [
          { name: 'Order no.', type: 'AUTO', prefix: 'ORD-' },
          { name: 'Order date', type: 'DATE' },
          { name: 'Customer', type: 'TEXT' },
          { name: 'Phone', type: 'TEXT' },
          { name: 'Items', type: 'TEXT' },
          { name: 'Subtotal', type: 'MONEY' },
          { name: 'Delivery', type: 'MONEY' },
          { name: 'Discount', type: 'MONEY' },
          { name: 'Total', type: 'FORMULA', formula: '{Subtotal} + {Delivery} - {Discount}' },
          { name: 'Payment', type: 'CHOICE', options: ['Cash on Delivery', 'bKash', 'Nagad', 'Bank transfer', 'Card'] },
          { name: 'Status', type: 'CHOICE', options: ['New', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled', 'Returned'] },
          { name: 'Delivered on', type: 'DATE' },
          { name: 'Notes', type: 'TEXT' },
        ],
        fnRows: [
          { label: 'Total', cells: { Subtotal: { fn: 'sum' }, Delivery: { fn: 'sum' }, Discount: { fn: 'sum' }, Total: { fn: 'sum' } } },
          { label: 'Delivered', cells: { Total: { fn: 'formula', formula: 'SUMIF({Status}, "Delivered", {Total})' } } },
        ],
        views: [
          { name: 'Open orders', filters: [{ field: 'Status', op: 'in', value: ['New', 'Confirmed', 'Shipped'] }] },
          { name: 'Delivered', filters: [{ field: 'Status', op: 'eq', value: 'Delivered' }] },
        ],
        rule: { amount: 'Total', date: 'Delivered on', direction: 'IN', when: [{ field: 'Status', op: 'eq', value: 'Delivered' }], description: 'Order {Order no.} · {Customer}' },
      },
    ],
  },
  {
    key: 'costs',
    name: 'Costs and Partners',
    description: 'What the business costs and who paid. Costs paid by Business money post to the Cash book.',
    tables: [
      PARTNERS,
      {
        name: 'Costs',
        color: '#d97706',
        fields: [
          { name: 'No.', type: 'AUTO', prefix: '#' },
          { name: 'Group', type: 'TEXT' },
          { name: 'Item', type: 'TEXT' },
          { name: 'Monthly rate', type: 'MONEY' },
          { name: 'Months', type: 'NUMBER' },
          { name: 'One-time', type: 'MONEY' },
          { name: 'Total', type: 'FORMULA', formula: '{Monthly rate} * {Months} + {One-time}' },
          { name: 'Paid by', type: 'LINK', to: 'Partners' },
          { name: 'Paid on', type: 'DATE' },
          { name: 'Status', type: 'FORMULA', formula: 'IF({Paid by} = "", "Due", "Paid")' },
          { name: 'Notes', type: 'TEXT' },
        ],
        fnRows: [
          { label: 'Total', cells: { Total: { fn: 'sum' } } },
          { label: 'Still due', cells: { Total: { fn: 'formula', formula: 'SUMIF({Status}, "Due", {Total})' } } },
        ],
        views: [{ name: 'Still due', filters: [{ field: 'Status', op: 'eq', value: 'Due' }] }],
        rule: { amount: 'Total', date: 'Paid on', direction: 'OUT', when: [{ field: 'Paid by', op: 'eq', value: 'Business money' }], description: '{Item}' },
      },
    ],
  },
  {
    key: 'clients',
    name: 'Clients',
    description: 'The people and companies you work with.',
    tables: [
      {
        name: 'Clients',
        color: '#0891b2',
        fields: [
          { name: 'Name', type: 'TEXT' },
          { name: 'Phone', type: 'TEXT' },
          { name: 'Email', type: 'TEXT' },
          { name: 'City', type: 'TEXT' },
          { name: 'Notes', type: 'TEXT' },
        ],
      },
    ],
  },
  {
    key: 'members',
    name: 'Members and dues',
    description: 'A club or association: who joined and who has paid.',
    tables: [
      {
        name: 'Members',
        color: '#db2777',
        fields: [
          { name: 'Name', type: 'TEXT' },
          { name: 'Joined', type: 'DATE' },
          { name: 'Yearly dues', type: 'MONEY' },
          { name: 'Paid', type: 'TICK' },
          { name: 'Notes', type: 'TEXT' },
        ],
        fnRows: [{ label: 'Total', cells: { 'Yearly dues': { fn: 'sum' }, Paid: { fn: 'count' } } }],
        rule: { amount: 'Yearly dues', direction: 'IN', when: [{ field: 'Paid', op: 'notempty' }], description: 'Dues · {Name}' },
      },
    ],
  },
  {
    key: 'appointments',
    name: 'Appointments',
    description: 'Services you give: client, price and status. Done appointments post to the Cash book.',
    tables: [
      {
        name: 'Appointments',
        color: '#2457d6',
        fields: [
          { name: 'Date', type: 'DATE' },
          { name: 'Client', type: 'TEXT' },
          { name: 'Service', type: 'TEXT' },
          { name: 'Price', type: 'MONEY' },
          { name: 'Status', type: 'CHOICE', options: ['Booked', 'Done', 'Cancelled'] },
          { name: 'Staff', type: 'TEXT' },
        ],
        fnRows: [{ label: 'Total', cells: { Price: { fn: 'sum' } } }, { label: 'Done', cells: { Price: { fn: 'formula', formula: 'SUMIF({Status}, "Done", {Price})' } } }],
        rule: { amount: 'Price', date: 'Date', direction: 'IN', when: [{ field: 'Status', op: 'eq', value: 'Done' }], description: '{Service} · {Client}' },
      },
    ],
  },
  {
    key: 'rentals',
    name: 'Tenants and rent',
    description: 'Rented units, rent and who has paid this month.',
    tables: [
      {
        name: 'Tenants',
        color: '#64748b',
        fields: [
          { name: 'Tenant', type: 'TEXT' },
          { name: 'Unit', type: 'TEXT' },
          { name: 'Monthly rent', type: 'MONEY' },
          { name: 'Paid this month', type: 'TICK' },
          { name: 'Notes', type: 'TEXT' },
        ],
        fnRows: [{ label: 'Total', cells: { 'Monthly rent': { fn: 'sum' } } }],
        rule: { amount: 'Monthly rent', direction: 'IN', when: [{ field: 'Paid this month', op: 'notempty' }], description: 'Rent · {Tenant}' },
      },
    ],
  },
];
