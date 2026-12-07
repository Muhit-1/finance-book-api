import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { BusinessModule } from '../business/business.module.js';
import { BusinessTemplatesService } from './business-templates.service.js';
import { CopyController } from './copy.controller.js';
import { CopyService } from './copy.service.js';
import { ExportController } from './export.controller.js';
import { ExportService } from './export.service.js';
import { ImportController } from './import.controller.js';
import { ImportService } from './import.service.js';
import { PostingEngine } from './posting-engine.service.js';
import { RowsService } from './rows.service.js';
import { RulesService } from './rules.service.js';
import { SearchController } from './search.controller.js';
import { SearchService } from './search.service.js';
import { RowsController, TablesController } from './tables.controller.js';
import { TablesService } from './tables.service.js';
import { TemplatesService } from './templates.service.js';

@Module({
  imports: [AuthModule, BusinessModule, AuditModule],
  controllers: [TablesController, RowsController, ImportController, ExportController, SearchController, CopyController],
  providers: [TablesService, RowsService, RulesService, PostingEngine, TemplatesService, ImportService, ExportService, SearchService, CopyService, BusinessTemplatesService],
  exports: [TablesService, RowsService, RulesService, PostingEngine, TemplatesService],
})
export class TablesModule {}
