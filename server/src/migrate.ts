import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const DEV_DEFAULT_DATABASE_URL =
  'postgres://you@localhost:5432/changshi_xiaoben';

export function resolveMigrationsFolder(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle');
}

export function resolveDatabaseUrl(
  envInput: NodeJS.ProcessEnv = process.env,
): string {
  const configured = envInput.DATABASE_URL?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  if (envInput.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL is required when NODE_ENV=production');
  }
  return DEV_DEFAULT_DATABASE_URL;
}

export async function runMigrations(
  databaseUrl: string = resolveDatabaseUrl(),
): Promise<void> {
  const migrationsFolder = resolveMigrationsFolder();
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const db = drizzle(sql);
    await migrate(db, { migrationsFolder });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function isCurrentEntrypoint(entryArg: string | undefined): boolean {
  if (entryArg === undefined) {
    return false;
  }
  const modulePath = fileURLToPath(import.meta.url);
  const resolvedArg = resolve(entryArg);
  try {
    return realpathSync(resolvedArg) === realpathSync(modulePath);
  } catch {
    return resolvedArg === modulePath;
  }
}

if (isCurrentEntrypoint(process.argv[1])) {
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
    });
}
