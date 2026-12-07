import { AdminAuditService } from '../platform/admin-audit.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

// The ONLY way to make or remove a super admin. It runs on the server (a terminal in the API container), so
// whoever can run it already controls the server; no web or app route can do this. Every run is written to the staff
// audit log. Pure of Nest: it gets the database and a way to print, so every rule here is a plain test.

export const USAGE = `Super admin (server terminal only)

  node dist/cli/superadmin.js promote --email someone@example.com
  node dist/cli/superadmin.js demote  --email someone@example.com --yes
  node dist/cli/superadmin.js list

"promote" needs an existing account: register in the web app first.
"demote" refuses to remove the last super admin.`;

const TERMINAL_ACTOR = { id: null, email: 'terminal', role: 'SUPER_ADMIN' } as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ParsedArgs {
  command: 'promote' | 'demote' | 'list' | 'help';
  email?: string;
  yes: boolean;
  error?: string;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') return { command: 'help', yes: false };
  if (command !== 'promote' && command !== 'demote' && command !== 'list') return { command: 'help', yes: false, error: `Unknown command "${command}".` };
  let email: string | undefined;
  let yes = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--email') email = rest[++i]?.trim().toLowerCase();
    else if (rest[i] === '--yes') yes = true;
    else return { command: 'help', yes: false, error: `Unknown option "${rest[i]}".` };
  }
  if (command !== 'list' && (!email || !EMAIL.test(email) || email.length > 254)) return { command: 'help', yes, error: 'Give a valid address with --email.' };
  return { command, email, yes };
}

type Db = Pick<PrismaService, 'user' | 'adminAuditEvent' | '$transaction'>;

/** Returns the process exit code (0 = done or nothing to do, 1 = refused or failed). */
export async function runSuperAdmin(prisma: Db, argv: string[], print: (line: string) => void): Promise<number> {
  const args = parseArgs(argv);
  if (args.command === 'help') {
    if (args.error) print(`${args.error}\n`);
    print(USAGE);
    return args.error ? 1 : 0;
  }
  const audit = new AdminAuditService(prisma as PrismaService);

  if (args.command === 'list') {
    const rows = await prisma.user.findMany({ where: { role: 'SUPER_ADMIN' }, select: { email: true, disabledAt: true }, orderBy: { createdAt: 'asc' } });
    if (rows.length === 0) print('No super admin yet. Make one with: promote --email you@example.com');
    for (const r of rows) print(`${r.email}  ${r.disabledAt ? 'deactivated' : 'active'}`);
    return 0;
  }

  const email = args.email!;
  if (args.command === 'promote') {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email }, select: { id: true, role: true, disabledAt: true } });
      if (!existing) {
        print(`There is no account for ${email}. Sign up in the web app first, then run this again.`);
        return 1;
      }
      if (existing.role === 'SUPER_ADMIN') {
        print(`${email} is already a super admin. Nothing changed.`);
        return 0;
      }
      if (existing.disabledAt) {
        print(`${email} is deactivated. Activate the account in the admin panel first.`);
        return 1;
      }
      await tx.user.update({ where: { id: existing.id }, data: { role: 'SUPER_ADMIN' }, select: { id: true } });
      await audit.record(tx, { actor: TERMINAL_ACTOR, via: 'cli', action: 'superadmin.promote', target: { id: existing.id, email } });
      print(`${email} is now a super admin.`);
      return 0;
    });
  }

  // demote
  if (!args.yes) {
    print('This removes super admin rights. Add --yes to confirm.');
    return 1;
  }
  return prisma.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { email }, select: { id: true, role: true } });
    if (!target || target.role !== 'SUPER_ADMIN') {
      print(`${email} is not a super admin. Nothing changed.`);
      return 0;
    }
    const count = await tx.user.count({ where: { role: 'SUPER_ADMIN' } });
    if (count <= 1) {
      print('That is the last super admin. Make another one first, then remove this one.');
      return 1;
    }
    await tx.user.update({ where: { id: target.id }, data: { role: 'USER' } });
    await audit.record(tx, { actor: TERMINAL_ACTOR, via: 'cli', action: 'superadmin.demote', target: { id: target.id, email } });
    print(`${email} is no longer a super admin.`);
    return 0;
  });
}
