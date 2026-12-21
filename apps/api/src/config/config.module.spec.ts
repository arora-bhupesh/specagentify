import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import type { AppEnv } from './env';

describe('AppConfigModule', () => {
  const savedEnv = { ...process.env };
  const savedCwd = process.cwd();
  let emptyDir: string;

  beforeEach(() => {
    // `ConfigModule.forRoot()` reads `<cwd>/.env` and validates as soon as
    // config.module is imported (the error only surfaces at compile). Run from
    // an empty folder and import everything fresh, so only the variables below
    // count, not a developer's apps/api/.env.
    emptyDir = mkdtempSync(join(tmpdir(), 'config-module-'));
    process.chdir(emptyDir);
    jest.resetModules();
  });

  afterEach(() => {
    process.chdir(savedCwd);
    rmSync(emptyDir, { recursive: true, force: true });
    process.env = { ...savedEnv };
  });

  it('returns undefined, not the raw empty string, for a blank optional variable', async () => {
    // As written by `cp apps/api/env.example apps/api/.env`.
    process.env = {
      PATH: savedEnv.PATH,
      NODE_ENV: 'development',
      DISABLE_AUTH: 'true',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      DIRECT_URL: 'postgresql://u:p@localhost:5432/db',
      CORS_ORIGIN: 'http://localhost:5173',
      AWS_REGION: 'us-east-1',
      S3_BUCKET: 'bucket',
      PUBLIC_API_URL: '',
      LLM_BASE_URL: '',
    };
    const { Test } = await import('@nestjs/testing');
    const { ConfigService: Config } = await import('@nestjs/config');
    const { AppConfigModule } = await import('./config.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule],
    }).compile();
    const config = moduleRef.get<ConfigService<AppEnv, true>>(Config);

    expect(config.get('PUBLIC_API_URL', { infer: true })).toBeUndefined();
    expect(config.get('LLM_BASE_URL', { infer: true })).toBeUndefined();
    expect(config.get('CORS_ORIGIN', { infer: true })).toEqual([
      'http://localhost:5173',
    ]);
    await moduleRef.close();
  });
});
