import { PrismaClient } from '@specagentify/database';
import { DEFAULT_INTEGRATION_DATABASE_URL } from './database-url';

const SCHEMA_PATTERN = /^it_[a-z0-9]+_[a-f0-9]{6}$/;

/** Drops the run's schema (set KEEP_INTEGRATION_SCHEMA=1 to inspect it). */
export default async function globalTeardown(): Promise<void> {
  const schema = process.env.INTEGRATION_SCHEMA;
  if (
    !schema ||
    !SCHEMA_PATTERN.test(schema) ||
    process.env.KEEP_INTEGRATION_SCHEMA === '1'
  ) {
    return;
  }
  const prisma = new PrismaClient({
    datasourceUrl:
      process.env.INTEGRATION_DATABASE_URL ?? DEFAULT_INTEGRATION_DATABASE_URL,
  });
  try {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await prisma.$disconnect();
  }
}
