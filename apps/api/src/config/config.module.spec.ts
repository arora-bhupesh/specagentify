import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AppConfigModule } from './config.module';
import type { AppEnv } from './env';

describe('AppConfigModule', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('returns undefined, not the raw empty string, for a blank optional variable', async () => {
    // As written by `cp apps/api/env.example apps/api/.env`.
    process.env = {
      ...saved,
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      DIRECT_URL: 'postgresql://u:p@localhost:5432/db',
      CORS_ORIGIN: 'http://localhost:5173',
      AWS_REGION: 'us-east-1',
      S3_BUCKET: 'bucket',
      PUBLIC_API_URL: '',
      LLM_BASE_URL: '',
    };
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule],
    }).compile();
    const config = moduleRef.get<ConfigService<AppEnv, true>>(ConfigService);

    expect(config.get('PUBLIC_API_URL', { infer: true })).toBeUndefined();
    expect(config.get('LLM_BASE_URL', { infer: true })).toBeUndefined();
    expect(config.get('CORS_ORIGIN', { infer: true })).toEqual([
      'http://localhost:5173',
    ]);
    await moduleRef.close();
  });
});
