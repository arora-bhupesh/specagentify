import { randomBytes } from 'node:crypto';
import { DEFAULT_INTEGRATION_RABBITMQ_URL } from './database-url';

/**
 * Baseline env for every integration test file. DATABASE_URL comes from
 * global-setup. A file may change auth settings before importing the app.
 */
const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  CORS_ORIGIN: 'http://localhost:5173',
  DISABLE_AUTH: 'true',
  SUPABASE_URL: '',
  SUPABASE_JWT_SECRET: '',
  AWS_REGION: 'us-east-1',
  S3_BUCKET: 'specagentify-test',
  SECRETS_ENCRYPTION_KEYS: JSON.stringify({ test: randomBytes(32).toString('base64') }),
  // Only the worker suites connect; the API never does.
  RABBITMQ_URL:
    process.env.INTEGRATION_RABBITMQ_URL ?? DEFAULT_INTEGRATION_RABBITMQ_URL,
};

for (const [key, value] of Object.entries(defaults)) {
  process.env[key] = value;
}
