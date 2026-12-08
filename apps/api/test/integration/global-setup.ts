import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { DEFAULT_INTEGRATION_DATABASE_URL, withSchema } from './database-url';

const DATABASE_PACKAGE = resolve(__dirname, '../../../../packages/database');

/** Creates a throwaway schema and applies every migration to it. */
export default function globalSetup(): void {
  const baseUrl =
    process.env.INTEGRATION_DATABASE_URL ?? DEFAULT_INTEGRATION_DATABASE_URL;
  const schema = `it_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
  const url = withSchema(baseUrl, schema);

  try {
    execFileSync(
      resolve(DATABASE_PACKAGE, 'node_modules/.bin/prisma'),
      ['migrate', 'deploy'],
      {
        cwd: DATABASE_PACKAGE,
        env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
        stdio: 'pipe',
      },
    );
  } catch (error) {
    const output =
      (error as { stderr?: Buffer; stdout?: Buffer }).stderr?.toString() ?? '';
    throw new Error(
      `Could not migrate integration schema. Is Postgres running (pnpm db:up)?\n${output}`,
    );
  }

  // Inherited by the test workers (setup-env.ts) and globalTeardown.
  process.env.INTEGRATION_SCHEMA = schema;
  process.env.DATABASE_URL = url;
  process.env.DIRECT_URL = url;
}
