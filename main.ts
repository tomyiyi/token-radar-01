// Pre-Token Radar entry point (Node 22+, zero external dependencies).
//
// Reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>),
// runs the peer-calibrated valuation model in lib/model.ts, validates every gate
// invariant, writes board.json + data.js, copies dashboard/ and screenshots/,
// and emits the deterministic dossier.json via vendor/makefun-board.ts.
//
// Local run:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_VERSION, boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));

/** Gate limits from reference/gate.json. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const VALID_IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Parse `--flag value` or `--flag=value` from process.argv. */
function readFlag(name: string, fallback: string): string {
  const exact = `--${name}`;
  const idx = process.argv.indexOf(exact);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const prefix = `${exact}=`;
  const eq = process.argv.find((item) => item.startsWith(prefix));
  return eq === undefined ? fallback : eq.slice(prefix.length);
}

/** Resolve the input snapshot path from a file or directory argument. */
function resolveSnapshotPath(rawInput: string): string {
  return rawInput.endsWith('.json') ? rawInput : join(rawInput, 'snapshot.json');
}

/** Copy regular non-dot files from `srcDir` into `dstDir`. */
function copyDirectoryFiles(srcDir: string, dstDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  mkdirSync(dstDir, { recursive: true });
  const copied: string[] = [];
  for (const entry of readdirSync(srcDir).sort()) {
    if (entry.startsWith('.')) continue;
    const fullSrc = join(srcDir, entry);
    if (!statSync(fullSrc).isFile()) continue;
    copyFileSync(fullSrc, join(dstDir, entry));
    copied.push(entry);
  }
  return copied;
}

/** Format large USD figures concisely for CLI telemetry. */
function fmtUsdCompact(value: number): string {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${Math.round(value)}`;
}

function main(): void {
  const inputPath = resolveSnapshotPath(readFlag('input', '/input'));
  if (!existsSync(inputPath)) {
    process.stderr.write(`token radar: snapshot not found at ${inputPath}; pass --input <snapshot.json|dir>\n`);
    process.exit(2);
  }

  const outputDir = readFlag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  const snapshot = parseSnapshot(readFileSync(inputPath, 'utf8'));
  const { board, radar } = buildRadar(snapshot);

  const gateError = boardIssue(board, snapshot);
  if (gateError !== null) {
    process.stderr.write(`token radar: board rejected by gate invariants: ${gateError}\n`);
    process.exit(1);
  }

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(outputDir, 'data.js'), dataScript(radar));

  const dashFiles = copyDirectoryFiles(join(ROOT_DIR, 'dashboard'), join(outputDir, 'dashboard'));
  const shotFiles = copyDirectoryFiles(join(ROOT_DIR, 'screenshots'), join(outputDir, 'screenshots'));

  if (shotFiles.length < 3) {
    process.stderr.write(`token radar: expected at least 3 screenshots, found ${shotFiles.length}\n`);
    process.exit(1);
  }
  for (const name of shotFiles) {
    if (!VALID_IMAGE_NAME.test(name)) {
      process.stderr.write(`token radar: invalid screenshot filename: ${name}\n`);
      process.exit(1);
    }
  }

  const dossierJson = buildDossier(outputDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: DASHBOARD_CAPS,
  });
  writeFileSync(join(outputDir, 'dossier.json'), dossierJson);

  const topPreview = board
    .slice(0, 3)
    .map((r) => `#${r.rank} ${r.name} (${fmtUsdCompact(r.implied_value_usd)})`)
    .join(' | ');

  process.stdout.write(
    `token radar [${MODEL_VERSION}]: ${snapshot.protocols.length} protocols, ` +
      `${snapshot.watchlist.length} watchlist, ${board.length} ranked (${radar.early_size} early, ${radar.live_size} live anchors)\n` +
      `token radar top3: ${topPreview}\n` +
      `token radar artifacts: board.json, data.js, dashboard (${dashFiles.length} files), screenshots (${shotFiles.length} images), dossier.json\n`,
  );
}

main();
