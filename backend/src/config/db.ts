import { PrismaClient } from '@prisma/client';
import { env } from './env';

export const prisma = new PrismaClient({
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

/** Connect to PostgreSQL and verify the connection with a lightweight query. */
export async function connectDatabase(): Promise<void> {
  await prisma.$connect();
  await prisma.$queryRaw`SELECT 1`;
}

/** Disconnect the Prisma client cleanly. */
export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
}
