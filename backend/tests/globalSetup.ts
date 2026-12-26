import { execSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';

const ADMIN_DB_URL =
  process.env.TEST_ADMIN_DATABASE_URL ??
  'postgresql://tomato:tomato123@localhost:5432/tomato_live?schema=public';
const TEST_DB_NAME = 'tomato_test';
const DEFAULT_TEST_DB_URL = `postgresql://tomato:tomato123@localhost:5432/${TEST_DB_NAME}?schema=public`;

export async function setup(): Promise<void> {
  const customTestDbUrl = process.env.TEST_DATABASE_URL?.trim();
  const targetDbUrl = customTestDbUrl || DEFAULT_TEST_DB_URL;

  if (!targetDbUrl.includes('tomato_test')) {
    throw new Error(
      'Refusing to run test setup unless TEST_DATABASE_URL targets a database containing "tomato_test".',
    );
  }

  if (!customTestDbUrl) {
    const adminClient = new PrismaClient({
      datasources: { db: { url: ADMIN_DB_URL } },
    });

    try {
      const existing = await adminClient.$queryRawUnsafe<Array<{ exists: number }>>(
        `SELECT 1 AS exists FROM pg_database WHERE datname = '${TEST_DB_NAME}'`,
      );

      if (existing.length === 0) {
        await adminClient.$executeRawUnsafe(`CREATE DATABASE "${TEST_DB_NAME}"`);
      }
    } finally {
      await adminClient.$disconnect();
    }
  }

  execSync('npx prisma migrate deploy', {
    env: {
      ...process.env,
      DATABASE_URL: targetDbUrl,
    },
    stdio: 'pipe',
  });
}
