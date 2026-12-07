import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { closeDbConnection, db } from './db/index.js';

export function resolveMigrationsFolder(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle');
}

export async function runMigrations(): Promise<void> {
  const migrationsFolder = resolveMigrationsFolder();
  await migrate(db, { migrationsFolder });
}

const entryArg = process.argv[1];
const isEntrypoint =
  entryArg !== undefined && resolve(entryArg) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  runMigrations()
    .then(() => {
      console.info(
        JSON.stringify({
          event: 'db.migrate.ok',
          migrationsFolder: resolveMigrationsFolder(),
        }),
      );
    })
    .catch((err) => {
      console.error('[db:migrate] failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDbConnection();
    });
}
