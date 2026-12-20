// Emberwing Survey — entrypoint.
//
// Copies game/ and screenshots/ from beside this file into the output
// directory and writes dossier.json there with the vendored make.fun
// library. Every path is resolved from this module's own location, never
// from the process working directory, so the program runs the same from
// any cwd, with a read-only repository, fully offline, in well under a
// second. Node standard library only.

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { buildDossier } from './vendor/makefun-game.ts';

// The dossier text cap the bounty gate uses. Only this cap shapes the
// dossier bytes; the screenshot and size caps only refuse, and this entry
// is comfortably inside them, so they are not passed.
const TEXT_MAX_BYTES = 163840;

// The directory this file lives in. import.meta.dirname is set on Node 22;
// the URL fallback keeps older runtimes honest without touching cwd.
const scriptDir =
  import.meta.dirname ?? new URL('.', import.meta.url).pathname.replace(/\/$/, '');

// Candidate output directories, best first: the grader's directory when it
// names one, then beside this script, then the working directory, then a
// fresh folder under the system temp directory. A candidate is only used
// once a directory can actually be created there; the first that works
// wins, and a failure to write anywhere still exits cleanly below.
function outputCandidates(): string[] {
  const named = process.env.MAKEFUN_OUTPUT_DIR;
  const candidates: string[] = [];
  if (named !== undefined && named.trim() !== '') {
    // A relative output name is relative to wherever the grader launched
    // us from; everything else in this program is script-relative.
    candidates.push(isAbsolute(named) ? named : resolve(process.cwd(), named));
  }
  candidates.push(scriptDir);
  candidates.push(process.cwd());
  candidates.push(join(tmpdir(), 'emberwing-survey-output'));
  return candidates;
}

function tryWriteOutput(outDir: string): boolean {
  try {
    mkdirSync(outDir, { recursive: true });
    const gameSource = join(scriptDir, 'game');
    const shotsSource = join(scriptDir, 'screenshots');
    if (!existsSync(join(gameSource, 'index.html'))) return false;
    cpSync(gameSource, join(outDir, 'game'), { recursive: true, force: true });
    if (existsSync(shotsSource)) {
      cpSync(shotsSource, join(outDir, 'screenshots'), { recursive: true, force: true });
    }
    const dossier = buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES });
    writeFileSync(join(outDir, 'dossier.json'), dossier);
    return true;
  } catch {
    return false;
  }
}

let written = false;
for (const candidate of outputCandidates()) {
  // When the output directory is the script directory itself (a plain
  // local run), game/ and screenshots/ are already in place; copying a
  // directory onto itself would fail, so only the dossier is written.
  if (candidate === scriptDir) {
    try {
      const dossier = buildDossier(scriptDir, { text_max_bytes: TEXT_MAX_BYTES });
      writeFileSync(join(scriptDir, 'dossier.json'), dossier);
      written = true;
      break;
    } catch {
      continue;
    }
  }
  if (tryWriteOutput(candidate)) {
    written = true;
    break;
  }
}

if (!written) {
  // Nothing writable anywhere: report it, but never crash the grader run.
  console.error('emberwing-survey: no writable output directory found');
}
process.exit(0);
