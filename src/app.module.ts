import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { EncryptionModule } from './encryption/encryption.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BusinessModule } from './business/business.module.js';
import { CategoryModule } from './category/category.module.js';
import { AccountModule } from './account/account.module.js';
import { TransactionModule } from './transaction/transaction.module.js';
import { ClientModule } from './client/client.module.js';
import { InvoiceModule } from './invoice/invoice.module.js';
import { InvoiceScanModule } from './invoice-scan/invoice-scan.module.js';
import { ReportModule } from './report/report.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { AccessGrantModule } from './access-grant/access-grant.module.js';
import { MeModule } from './me/me.module.js';
import { PushModule } from './push/push.module.js';
import { PostingModule } from './posting/posting.module.js';
import { TablesModule } from './tables/tables.module.js';
import { AuditModule } from './audit/audit.module.js';
import { TrustModule } from './trust/trust.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { SupportModule } from './support/support.module.js';
import { AdminModule } from './admin/admin.module.js';
import { UsageInterceptor } from './platform/usage.interceptor.js';
import { IdempotencyInterceptor } from './common/idempotency.interceptor.js';
import { RateLimitGuard } from './common/rate-limit.guard.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    PrismaModule,
    PlatformModule,
    EncryptionModule,
    AuthModule,
    BusinessModule,
    CategoryModule,
    AccountModule,
    TransactionModule,
    PostingModule,
    TablesModule,
    AuditModule,
    TrustModule,
    ClientModule,
    InvoiceModule,
    InvoiceScanModule,
    ReportModule,
    DashboardModule,
    AccessGrantModule,
    MeModule,
    PushModule,
    SupportModule,
    AdminModule,
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_GUARD, useClass: RateLimitGuard }, { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor }, { provide: APP_INTERCEPTOR, useClass: UsageInterceptor }],
})
export class AppModule {}
