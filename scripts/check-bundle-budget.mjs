import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const BUDGET_BYTES = 153_600;
const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = resolve(ROOT_DIR, 'web/dist');
const INDEX_HTML_PATH = resolve(DIST_DIR, 'index.html');
const ASSETS_DIR = resolve(DIST_DIR, 'assets');

const ZOD_RUNTIME_SIGNATURES = [
  'ZodError',
  '$ZodError',
  'zod/v4',
  'unrecognized_keys',
  'invalid_union',
];

function extractEntryScriptPaths(html) {
  const entryPaths = new Set();

  const scriptTags = html.match(/<script\b[^>]*>/gi) ?? [];
  for (const tag of scriptTags) {
    if (!/\btype\s*=\s*(?:["']module["']|module\b)/i.test(tag)) {
      continue;
    }
    const srcMatch = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    const src = srcMatch?.[1];
    if (src && src.startsWith('/assets/') && src.endsWith('.js')) {
      entryPaths.add(src);
    }
  }

  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    if (
      !/\brel\s*=\s*(?:["'][^"']*\bmodulepreload\b[^"']*["']|modulepreload\b)/i.test(
        tag,
      )
    ) {
      continue;
    }
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    const href = hrefMatch?.[1];
    if (href && href.startsWith('/assets/') && href.endsWith('.js')) {
      entryPaths.add(href);
    }
  }

  return Array.from(entryPaths);
}

function findZodLeaks(assetsDir) {
  const jsFiles = readdirSync(assetsDir)
    .filter((name) => name.endsWith('.js'))
    .sort();
  const leaks = [];
  for (const file of jsFiles) {
    const content = readFileSync(resolve(assetsDir, file), 'utf-8');
    const matched = ZOD_RUNTIME_SIGNATURES.filter((sig) =>
      content.includes(sig),
    );
    if (matched.length > 0) {
      leaks.push({ file: `web/dist/assets/${file}`, matched });
    }
  }
  return { jsFilesCount: jsFiles.length, leaks };
}

function main() {
  const html = readFileSync(INDEX_HTML_PATH, 'utf-8');
  const entryPaths = extractEntryScriptPaths(html);

  if (entryPaths.length === 0) {
    console.error(
      `[check:budget] No module entry script found in ${INDEX_HTML_PATH}`,
    );
    process.exitCode = 1;
    return;
  }

  let totalRawBytes = 0;
  let totalGzipBytes = 0;

  for (const webPath of entryPaths) {
    const absPath = resolve(DIST_DIR, webPath.replace(/^\/+/, ''));
    const rawBuf = readFileSync(absPath);
    const gzipBuf = gzipSync(rawBuf);
    totalRawBytes += rawBuf.byteLength;
    totalGzipBytes += gzipBuf.byteLength;
    const kib = (gzipBuf.byteLength / 1024).toFixed(2);
    console.log(
      `[check:budget] entry=web/dist${webPath} raw=${rawBuf.byteLength} B gzip=${gzipBuf.byteLength} B (${kib} KiB)`,
    );
  }

  const totalKib = (totalGzipBytes / 1024).toFixed(2);
  const budgetKib = (BUDGET_BYTES / 1024).toFixed(2);
  const headroomBytes = BUDGET_BYTES - totalGzipBytes;

  console.log(
    `[check:budget] total_entry_raw=${totalRawBytes} B total_entry_gzip=${totalGzipBytes} B (${totalKib} KiB) budget=${BUDGET_BYTES} B (${budgetKib} KiB) headroom=${headroomBytes} B`,
  );

  const { jsFilesCount, leaks } = findZodLeaks(ASSETS_DIR);
  console.log(
    `[check:budget] zod_runtime_scan files=${jsFilesCount} leaks=${leaks.length}`,
  );

  let failed = false;
  if (totalGzipBytes > BUDGET_BYTES) {
    console.error(
      `[check:budget] FAIL: entry JS gzip ${totalGzipBytes} B exceeds budget ${BUDGET_BYTES} B (${budgetKib} KiB)`,
    );
    failed = true;
  }

  if (leaks.length > 0) {
    for (const leak of leaks) {
      console.error(
        `[check:budget] FAIL: zod runtime leak in ${leak.file} (${leak.matched.join(', ')})`,
      );
    }
    failed = true;
  }

  if (failed) {
    process.exitCode = 1;
    return;
  }

  console.log('[check:budget] PASS');
}

main();
