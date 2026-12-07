import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDbConnection, db } from '../src/db/index.js';
import { activationCode } from '../src/db/schema.js';
import { env } from '../src/env.js';
import {
  generateUniqueActivationCodes,
  hashActivationCode,
} from '../src/lib/activation-codes.js';
import { resolveRepoRoot } from './seed.js';

export const ROOT_DIR = resolveRepoRoot(import.meta.url);

export interface GenerateCodesArgs {
  readonly count: number;
  readonly batch: string;
  readonly outPath: string;
}

export interface GenerateCodesOptions extends GenerateCodesArgs {
  readonly pepper?: string;
}

export interface GenerateCodesResult {
  readonly count: number;
  readonly batch: string;
  readonly outPath: string;
  readonly codes: readonly string[];
}

type DatabaseInstance = typeof db;

export function stripLeadingDoubleDash(argv: readonly string[]): string[] {
  let start = 0;
  while (start < argv.length && argv[start] === '--') {
    start += 1;
  }
  return argv.slice(start);
}

export function resolveOutputPath(
  inputPath: string,
  rootDir: string = ROOT_DIR,
): string {
  if (isAbsolute(inputPath)) {
    return inputPath;
  }
  return resolve(rootDir, inputPath);
}

export function parseGenerateCodesArgs(
  argv: readonly string[],
  rootDir: string = ROOT_DIR,
): GenerateCodesArgs {
  const args = stripLeadingDoubleDash(argv);
  let countRaw: string | undefined;
  let batch: string | undefined;
  let outRaw: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (!token) {
      continue;
    }

    if (token === '--count') {
      countRaw = args[i + 1];
      i += 1;
    } else if (token.startsWith('--count=')) {
      countRaw = token.slice('--count='.length);
    } else if (token === '--batch') {
      batch = args[i + 1];
      i += 1;
    } else if (token.startsWith('--batch=')) {
      batch = token.slice('--batch='.length);
    } else if (token === '--out') {
      outRaw = args[i + 1];
      i += 1;
    } else if (token.startsWith('--out=')) {
      outRaw = token.slice('--out='.length);
    }
  }

  if (!countRaw || !/^\d+$/.test(countRaw)) {
    throw new Error(
      'Invalid or missing --count (must be a positive integer). Usage: pnpm codes:gen --count <N> --batch <name> --out <csv>',
    );
  }
  const count = Number.parseInt(countRaw, 10);
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`Invalid --count value: ${countRaw}`);
  }

  const trimmedBatch = batch?.trim() ?? '';
  if (!trimmedBatch || trimmedBatch.startsWith('--')) {
    throw new Error('Missing value for --batch');
  }

  const trimmedOut = outRaw?.trim() ?? '';
  if (!trimmedOut || trimmedOut.startsWith('--')) {
    throw new Error('Missing value for --out');
  }

  return {
    count,
    batch: trimmedBatch,
    outPath: resolveOutputPath(trimmedOut, rootDir),
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatCodesCsv(
  codes: readonly string[],
  batch: string,
): string {
  const escapedBatch = escapeCsvCell(batch);
  const lines = ['code,batch'];
  for (const code of codes) {
    lines.push(`${code},${escapedBatch}`);
  }
  return `${lines.join('\n')}\n`;
}

function writeFileAtomically(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = resolve(dir, `.codes-${process.pid}-${randomUUID()}.tmp`);
  writeFileSync(tempPath, content, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tempPath, filePath);
}

export async function generateAndStoreActivationCodes(
  options: GenerateCodesOptions,
  database: DatabaseInstance = db,
): Promise<GenerateCodesResult> {
  const codes = generateUniqueActivationCodes(options.count);
  const pepper = options.pepper ?? env.ACTIVATION_CODE_PEPPER;

  const rows = codes.map((code) => ({
    codeHash: hashActivationCode(code, pepper),
    batch: options.batch,
  }));

  await database.transaction(async (tx) => {
    await tx.insert(activationCode).values(rows);
  });

  const csvContent = formatCodesCsv(codes, options.batch);
  writeFileAtomically(options.outPath, csvContent);

  return {
    count: codes.length,
    batch: options.batch,
    outPath: options.outPath,
    codes,
  };
}

async function main(): Promise<void> {
  const args = parseGenerateCodesArgs(process.argv.slice(2));
  const result = await generateAndStoreActivationCodes(args);
  console.log(
    JSON.stringify(
      {
        count: result.count,
        batch: result.batch,
        outPath: result.outPath,
      },
      null,
      2,
    ),
  );
}

const entryArg = process.argv[1];
const isEntrypoint =
  entryArg !== undefined && resolve(entryArg) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main()
    .catch((err) => {
      console.error('[codes:gen] failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDbConnection();
    });
}
