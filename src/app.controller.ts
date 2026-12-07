import { Controller, Get, Optional } from '@nestjs/common';
import { PlatformSettingsService } from './platform/settings.service.js';
import { ConfigService } from '@nestjs/config';
import { AppService } from './app.service.js';
import { RateLimit } from './common/rate-limit.guard.js';

// Liveness probes (Docker health check, uptime monitors) poll every
// few seconds; the default 100/min would be fine for one prober but this
// leaves room for several without ever turning a healthy app "unhealthy".
const HEALTH_RATE_LIMIT = { limit: 600, windowMs: 60_000 };

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly config: ConfigService,
    @Optional() private readonly settings?: PlatformSettingsService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  // What a native app asks on start: the oldest version still allowed (APP_MIN_VERSION; below it every other
  // request answers 426) and the newest one (APP_LATEST_VERSION, for a gentle "update available"). Public.
  @Get('meta')
  @RateLimit(HEALTH_RATE_LIMIT)
  async getMeta() {
    const message = this.config.get<string>('APP_UPDATE_MESSAGE');
    // a banner and a maintenance message the admin panel can set (no release needed); both null when none
    const notice = (await this.settings?.notice()) ?? { announcement: null, maintenance: null, supportEmail: null };
    return {
      ...notice,
      minAppVersion: this.config.get<string>('APP_MIN_VERSION') ?? '0.0.0',
      latestAppVersion: this.config.get<string>('APP_LATEST_VERSION') ?? '0.0.0',
      message: message ? message.slice(0, 200) : null,
    };
  }

  // Deliberately does not touch the database: it answers "is the process up",
  // so a DB outage doesn't make the orchestrator restart a healthy API.
  @Get('health')
  @RateLimit(HEALTH_RATE_LIMIT)
  getHealth(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
