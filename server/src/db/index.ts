import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../env.js';
import * as schema from './schema.js';

export const sqlClient = postgres(env.DATABASE_URL, {
  max: 10,
});

export const db = drizzle(sqlClient, { schema });

export async function checkDbConnection(): Promise<boolean> {
  try {
    await sqlClient`select 1`;
    return true;
  } catch {
    return false;
  }
}

export async function closeDbConnection(): Promise<void> {
  await sqlClient.end({ timeout: 5 });
}
