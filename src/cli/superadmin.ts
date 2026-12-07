import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { runSuperAdmin } from './superadmin.logic.js';

// Entry point: `node dist/cli/superadmin.js promote --email you@example.com`. Starts only the database connection (no web
// server, no jobs), runs one command and exits.
@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env' }), PrismaModule] })
class CliModule {}

async function main(): Promise<number> {
  const app = await NestFactory.createApplicationContext(CliModule, { logger: ['error'] });
  try {
    return await runSuperAdmin(app.get(PrismaService), process.argv.slice(2), (line) => console.log(line));
  } finally {
    await app.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`Failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    process.exit(1);
  },
);
