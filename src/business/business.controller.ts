import { platformOf } from '../platform/ip.js';
import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards, Headers } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { BusinessService } from './business.service.js';
import { BusinessSummaryService } from './business-summary.service.js';
import { OpenedDto } from './dto/opened.dto.js';
import { CreateBusinessDto } from './dto/create-business.dto.js';
import { UpdateBusinessDto } from './dto/update-business.dto.js';

@UseGuards(JwtAuthGuard)
@Controller('businesses')
export class BusinessController {
  constructor(
    private readonly businessService: BusinessService,
    private readonly summaries: BusinessSummaryService,
  ) {}

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateBusinessDto) {
    return this.businessService.create(user.id, dto);
  }

  @Get()
  findAll(@CurrentUser() user: AuthenticatedUser) {
    return this.businessService.findAllForOwner(user.id);
  }

  // Everything the Home screen shows in one request: your businesses and the ones shared with you, with balance, role,
  // tables and when you last opened each. (Declared before ':id' so it is not read as an id.)
  @Get('summaries')
  listSummaries(@CurrentUser() user: AuthenticatedUser) {
    return this.summaries.list(user.id);
  }

  @Post(':id/opened')
  opened(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: OpenedDto, @Headers('x-platform') platform?: string) {
    return this.summaries.markOpened(user.id, id, dto.tableId, platformOf(platform));
  }

  // Read access follows assertAccess (owner or an active collaborator
  // grant) — a collaborator needs to read the business's own profile
  // (name, currency, etc.) even though they can't edit or delete it. Bank
  // numbers are withheld from collaborators (see findOneForViewer).
  @Get(':id')
  findOne(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.businessService.findOneForViewer(user.id, id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateBusinessDto,
  ) {
    return this.businessService.update(user.id, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.businessService.remove(user.id, id);
  }
}
