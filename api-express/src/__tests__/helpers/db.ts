import prisma from '~/prisma';

/**
 * Empties every table between tests. TRUNCATE ... CASCADE in one statement so foreign keys
 * never order the deletes, and RESTART IDENTITY so autoincrement ids are comparable
 * across tests.
 */
export async function truncateAll() {
  const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT LIKE '_prisma%'
  `;
  if (!tables.length) return;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}
