// Token Radar v2 (Node 22, standard library only).
//
// Reads the sealed DefiLlama snapshot (default /input/snapshot.json), fits the valuation
// model in lib/model.ts, and writes into the output directory:
//   board.json    the ranked board (risk-adjusted expected value per protocol)
//   data.js       the dashboard's data payload (window.RADAR), from the same pass
//   dashboard/    a copy of this repository's static dashboard
//   screenshots/  a copy of this repository's screenshots
//   dossier.json  buildDossier from vendor/makefun-board.ts, written last
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
// The program is deterministic: two runs on the same snapshot write the same bytes.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar v2: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar v2: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar v2: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and the audit view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar v2: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

const m = radar;
process.stdout.write(
  `token radar v2: ${m.universe} protocols -> ${m.lanes.farmable} farmable + ${m.lanes.monitor} monitor = ${board.length} board rows; ` +
    `${m.lanes.excluded} excluded-derivative, ${m.lanes.traded} traded; watchlist ${m.watchlistCovered}/${m.watchlistTotal}\n` +
    `token radar v2: benchmarks ${m.benchmarks}; naive CV ${m.naive.cv.toFixed(2)}x / WF ${m.naive.wf.toFixed(2)}x; ` +
    `model CV ${m.ablation.cvError.toFixed(2)}x / WF ${m.ablation.wfError.toFixed(2)}x; band coverage CV ${(m.bands.cvCoverage * 100).toFixed(1)}% / WF ${(m.bands.wfCoverage * 100).toFixed(1)}%\n` +
    `token radar v2: odds universe ${m.odds.universe}; Brier ${m.odds.brier.toFixed(4)} vs base ${m.odds.baseBrier.toFixed(4)} (skill ${m.odds.skillPct.toFixed(1)}%), ECE ${m.odds.ecePp.toFixed(2)}pp\n`,
);
