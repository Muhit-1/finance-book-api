import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { DashboardService } from './dashboard.service.js';
import { HomeService } from './home.service.js';

@UseGuards(JwtAuthGuard)
@Controller()
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly homeService: HomeService,
  ) {}

  @Get('dashboard')
  getCombined(@CurrentUser() user: AuthenticatedUser) {
    return this.dashboardService.getCombinedDashboard(user.id);
  }

  // One request for a phone's first screen (balance, this month, recent entries, overdue invoices).
  @Get('businesses/:businessId/home')
  home(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string) {
    return this.homeService.home(user.id, businessId);
  }

  @Get('businesses/:businessId/dashboard')
  getForBusiness(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string) {
    return this.dashboardService.getBusinessDashboard(user.id, businessId);
  }
}
