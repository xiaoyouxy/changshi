import {
  execFileSync,
  spawn,
  type ChildProcess,
} from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIST_DIR = resolve(ROOT_DIR, 'web/dist');
const SERVER_DIST_ENTRY = resolve(ROOT_DIR, 'server/dist/index.js');
const SERVER_MIGRATE_ENTRY = resolve(ROOT_DIR, 'server/dist/migrate.js');

const DEFAULT_API_PORT = Number(process.env.E2E_API_PORT ?? '3110');
const DEFAULT_WEB_PORT = Number(process.env.E2E_WEB_PORT ?? '5180');
const E2E_SESSION_SECRET = 'e2e-session-secret-0123456789abcdef012345';
const E2E_ACTIVATION_PEPPER = 'e2e-activation-pepper-0123456789';

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
};

export interface E2eHarness {
  readonly webBaseUrl: string;
  readonly apiBaseUrl: string;
  readonly databaseUrl: string;
  readonly dbName: string;
  readonly serverLogPath: string;
  readonly tempDir: string;
  waitForEmailCode(
    email: string,
    purpose: 'register' | 'reset',
    skipCount?: number,
  ): Promise<string>;
  publishRevisions(revisions: readonly Record<string, unknown>[]): string;
  generateActivationCode(batch: string): string;
  stop(): Promise<void>;
}

function runCommand(
  cmd: string,
  args: readonly string[],
  envOverrides: Record<string, string> = {},
): string {
  return execFileSync(cmd, [...args], {
    cwd: ROOT_DIR,
    env: { ...process.env, ...envOverrides },
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(apiBaseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${apiBaseUrl}/api/health`);
      if (res.ok) {
        const body = (await res.json()) as { status?: string };
        if (body.status === 'ok') {
          return;
        }
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`API server failed health check at ${apiBaseUrl}: ${lastError}`);
}

function proxyApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  apiPort: number,
): void {
  const upstream = httpRequest(
    {
      hostname: '127.0.0.1',
      port: apiPort,
      path: req.url ?? '/',
      method: req.method ?? 'GET',
      headers: {
        ...req.headers,
        host: `127.0.0.1:${apiPort}`,
      },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );

  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    }
    res.end(JSON.stringify({ error: 'bad_gateway', message: err.message }));
  });

  req.pipe(upstream);
}

function serveStaticOrSpa(req: IncomingMessage, res: ServerResponse): void {
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  const relativePath = pathname.replace(/^\/+/, '');
  const candidate = resolve(WEB_DIST_DIR, relativePath);

  if (
    relativePath.length > 0 &&
    candidate.startsWith(WEB_DIST_DIR) &&
    existsSync(candidate) &&
    statSync(candidate).isFile()
  ) {
    const ext = extname(candidate).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(readFileSync(candidate));
    return;
  }

  const indexPath = join(WEB_DIST_DIR, 'index.html');
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-cache',
  });
  res.end(readFileSync(indexPath));
}

function parseCodesFromLog(
  logContent: string,
  email: string,
  purpose: 'register' | 'reset',
): string[] {
  const codes: string[] = [];
  for (const line of logContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed) as {
        event?: string;
        to?: string;
        purpose?: string;
        code?: string;
      };
      if (
        parsed.event === 'auth.email_code' &&
        parsed.to === email &&
        parsed.purpose === purpose &&
        typeof parsed.code === 'string'
      ) {
        codes.push(parsed.code);
      }
    } catch {
      continue;
    }
  }
  return codes;
}

function buildDatabaseUrl(dbName: string): string {
  const host = process.env.PGHOST?.trim() || 'localhost';
  const port = process.env.PGPORT?.trim() || '5432';
  const user = process.env.PGUSER?.trim();
  const password = process.env.PGPASSWORD;
  const auth = user
    ? `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ''}@`
    : '';
  return `postgres://${auth}${host}:${port}/${dbName}`;
}

export async function startE2eHarness(): Promise<E2eHarness> {
  if (
    !existsSync(SERVER_DIST_ENTRY) ||
    !existsSync(SERVER_MIGRATE_ENTRY) ||
    !existsSync(join(WEB_DIST_DIR, 'index.html'))
  ) {
    runCommand('pnpm', ['build']);
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'changshi-e2e-'));
  const dbName = `changshi_e2e_${Date.now()}_${process.pid}`;
  const databaseUrl = buildDatabaseUrl(dbName);
  const serverLogPath = join(tempDir, 'server.log');
  const apiPort = DEFAULT_API_PORT;
  const webPort = DEFAULT_WEB_PORT;
  const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
  const webBaseUrl = `http://127.0.0.1:${webPort}`;

  runCommand('psql', [
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `CREATE DATABASE "${dbName}"`,
  ]);

  let apiProcess: ChildProcess | null = null;
  let webServer: Server | null = null;
  let revisionFileCounter = 0;
  let stopped = false;

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;

    if (webServer) {
      await new Promise<void>((resolveClose) => {
        webServer?.close(() => resolveClose());
      });
      webServer = null;
    }

    if (apiProcess && apiProcess.exitCode === null) {
      const child = apiProcess;
      await new Promise<void>((resolveKill) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolveKill();
        }, 4_000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolveKill();
        });
        child.kill('SIGTERM');
      });
      apiProcess = null;
    }

    try {
      runCommand('psql', [
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`,
      ]);
    } catch {
      void 0;
    }

    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      void 0;
    }
  };

  try {
    runCommand('node', [SERVER_MIGRATE_ENTRY], {
      DATABASE_URL: databaseUrl,
      NODE_ENV: 'development',
    });

    runCommand('pnpm', ['db:seed', '--dir', 'data/fixtures'], {
      DATABASE_URL: databaseUrl,
      NODE_ENV: 'development',
    });

    const logStream = createWriteStream(serverLogPath, { flags: 'a' });
    apiProcess = spawn(process.execPath, [SERVER_DIST_ENTRY], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(apiPort),
        APP_ORIGIN: webBaseUrl,
        DATABASE_URL: databaseUrl,
        EMAIL_PROVIDER: 'console',
        SESSION_SECRET: E2E_SESSION_SECRET,
        ACTIVATION_CODE_PEPPER: E2E_ACTIVATION_PEPPER,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    apiProcess.stdout?.pipe(logStream);
    apiProcess.stderr?.pipe(logStream);

    await waitForHealth(apiBaseUrl);

    webServer = createServer((req, res) => {
      if ((req.url ?? '').startsWith('/api/')) {
        proxyApiRequest(req, res, apiPort);
        return;
      }
      serveStaticOrSpa(req, res);
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      webServer?.once('error', rejectListen);
      webServer?.listen(webPort, '127.0.0.1', () => {
        webServer?.off('error', rejectListen);
        resolveListen();
      });
    });
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    webBaseUrl,
    apiBaseUrl,
    databaseUrl,
    dbName,
    serverLogPath,
    tempDir,
    async waitForEmailCode(email, purpose, skipCount = 0) {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (existsSync(serverLogPath)) {
          const content = readFileSync(serverLogPath, 'utf-8');
          const matches = parseCodesFromLog(content, email, purpose);
          if (matches.length > skipCount) {
            return matches[matches.length - 1]!;
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(
        `Timed out waiting for ${purpose} email code for ${email} in ${serverLogPath}`,
      );
    },
    publishRevisions(revisions) {
      revisionFileCounter += 1;
      const revFilePath = join(tempDir, `revisions-${revisionFileCounter}.json`);
      writeFileSync(revFilePath, JSON.stringify(revisions, null, 2), 'utf-8');
      return runCommand('pnpm', ['db:publish-revisions', '--file', revFilePath], {
        DATABASE_URL: databaseUrl,
        NODE_ENV: 'development',
      });
    },
    generateActivationCode(batch) {
      const csvPath = join(tempDir, `codes-${batch}.csv`);
      runCommand(
        'pnpm',
        ['codes:gen', '--count', '1', '--batch', batch, '--out', csvPath],
        {
          DATABASE_URL: databaseUrl,
          NODE_ENV: 'development',
          ACTIVATION_CODE_PEPPER: E2E_ACTIVATION_PEPPER,
        },
      );
      const lines = readFileSync(csvPath, 'utf-8')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      const firstRow = lines[1];
      if (!firstRow) {
        throw new Error(`No activation code written to ${csvPath}`);
      }
      const code = firstRow.split(',')[0]?.trim();
      if (!code) {
        throw new Error(`Invalid CSV row in ${csvPath}: ${firstRow}`);
      }
      return code;
    },
    stop,
  };
}
