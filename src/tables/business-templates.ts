// Business templates: a whole starting workbook in one click. Each one is a list of the table templates
// (see templates.ts) that are applied to a new business; "blank" keeps the empty starter sheet.

export interface BusinessTemplateDef {
  key: string;
  name: string;
  description: string;
  // keys of table templates, applied in this order
  tableTemplates: string[];
}

export const BUSINESS_TEMPLATES: BusinessTemplateDef[] = [
  { key: 'blank', name: 'Blank', description: 'A Cash book and one empty sheet.', tableTemplates: [] },
  { key: 'online-shop', name: 'Online shop', description: 'Orders (delivered ones post to the Cash book), Costs and Partners.', tableTemplates: ['orders', 'costs'] },
  { key: 'freelancer', name: 'Freelancer', description: 'Clients, and Costs and Partners.', tableTemplates: ['clients', 'costs'] },
  { key: 'rental', name: 'Rental', description: 'Tenants and rent, and Costs and Partners.', tableTemplates: ['rentals', 'costs'] },
  { key: 'salon', name: 'Salon', description: 'Appointments, Clients, and Costs and Partners.', tableTemplates: ['appointments', 'clients', 'costs'] },
  { key: 'club', name: 'Club', description: 'Members and dues, and Costs and Partners.', tableTemplates: ['members', 'costs'] },
];

export const businessTemplateList = (tableNames: (key: string) => string[]) =>
  BUSINESS_TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description, tables: t.tableTemplates.flatMap(tableNames) }));
