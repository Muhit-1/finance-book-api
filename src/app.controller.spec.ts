import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;
  const env: Record<string, string> = {};

  beforeEach(async () => {
    for (const key of Object.keys(env)) delete env[key];
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService, { provide: ConfigService, useValue: { get: (key: string) => env[key] } }],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('health', () => {
    it('should report ok without any dependencies', () => {
      expect(appController.getHealth()).toEqual({ status: 'ok' });
    });
  });

  describe('meta', () => {
    it('allows every version until a minimum is set', async () => {
      expect(await appController.getMeta()).toEqual({ minAppVersion: '0.0.0', latestAppVersion: '0.0.0', message: null, announcement: null, maintenance: null, supportEmail: null });
    });

    it('tells an app the oldest and the newest version, and a short message', async () => {
      env.APP_MIN_VERSION = '1.2.0';
      env.APP_LATEST_VERSION = '1.4.1';
      env.APP_UPDATE_MESSAGE = 'x'.repeat(300);
      const meta = await appController.getMeta();
      expect(meta.minAppVersion).toBe('1.2.0');
      expect(meta.latestAppVersion).toBe('1.4.1');
      expect(meta.message).toHaveLength(200);
    });
  });
});
