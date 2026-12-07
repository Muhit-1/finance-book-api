import { readFileSync } from 'node:fs';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';

function packageVersion(): string {
  try {
    const raw = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
    return (JSON.parse(raw) as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

// "Is it us?": a quick look at the running server, for the System page. Nothing secret (no addresses, no keys, no env values).
@Injectable()
export class AdminSystemService {
  private readonly version = packageVersion();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async status() {
    const started = Date.now();
    let db = { ok: false, latencyMs: 0 };
    let migrations: number | null = null;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      db = { ok: true, latencyMs: Date.now() - started };
      const rows = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
      migrations = Number(rows[0]?.n ?? 0);
    } catch {
      // the page still answers: it is exactly when the database is down that it is needed
    }
    return {
      version: this.version,
      environment: this.config.get<string>('NODE_ENV') ?? 'development',
      node: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      db,
      migrationsApplied: migrations,
      push: this.config.get<string>('PUSH_ENABLED') !== 'false',
      adminIpAllowListOn: Boolean(this.config.get<string>('ADMIN_ALLOWED_IPS')),
    };
  }
}
