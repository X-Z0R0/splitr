// Prepare an Expo web export for GitHub Pages project hosting.
//
// Pages serves this repo under /splitr/, but the export emits absolute
// asset URLs ("/_expo/...", "/assets/...") that resolve to the domain
// root and 404. Rewrite them to document-relative ("./_expo/...") so
// the same files work under any subpath. Run on the *publish copy*
// only — the local dist served by the backend must stay root-based:
//
//   npm run build:web
//   cp -a dist/. <publish-dir>/
//   node scripts/fix-pages-base.mjs <publish-dir>
//   cp <publish-dir>/index.html <publish-dir>/404.html
//   touch <publish-dir>/.nojekyll   (so Pages serves the _expo folder)
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] || 'dist';
const REPLACEMENTS = [
  ['"/_expo/', '"./_expo/'],
  ['"/assets/', '"./assets/'],
  ['="/_expo/', '="./_expo/'],
  ['="/assets/', '="./assets/'],
  ['="/favicon.ico"', '="./favicon.ico"'],
];

let changed = 0;
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const file = join(dir, entry);
    if (statSync(file).isDirectory()) {
      walk(file);
    } else if (/\.(html|js|css)$/.test(entry)) {
      let text = readFileSync(file, 'utf8');
      const before = text;
      for (const [from, to] of REPLACEMENTS) text = text.split(from).join(to);
      if (text !== before) {
        writeFileSync(file, text);
        changed += 1;
      }
    }
  }
}

walk(root);
console.log(`fix-pages-base: rewrote asset paths in ${changed} file(s) under ${root}`);
