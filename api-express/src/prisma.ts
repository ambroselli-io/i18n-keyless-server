import { PrismaClient } from '@prisma/client';
// The same models, generated for SQLite (`npm run prisma-generate` writes both clients).
import { PrismaClient as SqlitePrismaClient } from '../prisma/sqlite/client';
import { DATABASE_URL } from './config.ts';

/**
 * One image, two databases. Prisma generates one client per provider, so both are shipped
 * and the URL decides: `file:` is SQLite (a self-hosted instance), anything else is
 * Postgres (the vendor's instance, and anyone who prefers it). The two clients expose the
 * same model types; the SQLite one is cast to the Postgres type the codebase imports.
 */
const isSqlite = !!DATABASE_URL && DATABASE_URL.startsWith('file:');

type Log = Array<{ emit: 'event'; level: 'query' }>;

function construct(log?: Log) {
  if (isSqlite) {
    return new SqlitePrismaClient({ log, datasourceUrl: DATABASE_URL }) as unknown as PrismaClient;
  }
  return new PrismaClient({ log, datasourceUrl: DATABASE_URL });
}

let prisma: PrismaClient;

if (process.env.NODE_ENV === 'production') {
  prisma = construct();
} else {
  const globalWithPrisma = global as typeof globalThis & {
    prisma: PrismaClient;
  };
  if (!globalWithPrisma.prisma) {
    globalWithPrisma.prisma = construct([{ emit: 'event', level: 'query' }]);
  }
  prisma = globalWithPrisma.prisma;
}

export default prisma;
