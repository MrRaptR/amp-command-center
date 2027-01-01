#!/usr/bin/env node
/**
 * Automated syntax, integrity, and regression smoke tests for AMP Command Center.
 * Run before promoting `testing` -> `main`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.quarantine', '.wrangler', 'data']);

let failures = 0;
function ok(msg) { console.log(`  [PASS] ${msg}`); }
function fail(msg) { failures++; console.error(`  [FAIL] ${msg}`); }

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const files = walk(root);
const jsFiles = files.filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));

console.log(`1. Syntax-checking ${jsFiles.length} JS/MJS files...`);
for (const f of jsFiles) {
  const rel = path.relative(root, f).split(path.sep).join('/');
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (err) {
    fail(`Syntax error in ${rel}: ${(err.stderr || err.message).toString().trim()}`);
  }
}
if (failures === 0) ok(`All ${jsFiles.length} JS/MJS files passed syntax check`);

console.log('2. Checking JSON config files...');
for (const rel of ['package.json', '.quarantine-rules.example.json']) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) { fail(`Missing ${rel}`); continue; }
  try { JSON.parse(fs.readFileSync(full, 'utf8')); ok(`Valid JSON: ${rel}`); }
  catch (e) { fail(`Invalid JSON in ${rel}: ${e.message}`); }
}

console.log('3. Checking frontend exports and required constants...');
const modalsPath = path.join(root, 'public', 'js', 'modals.js');
if (fs.existsSync(modalsPath)) {
  const src = fs.readFileSync(modalsPath, 'utf8');
  for (const reqSym of ['const SHORT_DOMAIN_MAP', 'const RESERVED_SUBDOMAINS', 'openCreateInstanceModal', 'openDeleteInstanceModal', 'openEditorUpgradeModal', 'openReviewRequestModal']) {
    if (src.includes(reqSym)) ok(`modals.js defines ${reqSym}`);
    else fail(`modals.js missing ${reqSym}`);
  }
  const exportsFound = [...src.matchAll(/^export\s+(?:async\s+)?function\s+(\w+)/gm)].map((m) => m[1]);
  const seen = new Set();
  for (const name of exportsFound) {
    if (seen.has(name)) fail(`Duplicate export in modals.js: ${name}`);
    seen.add(name);
  }
  if (exportsFound.length === seen.size) ok(`No duplicate exports in modals.js (${exportsFound.length} exports)`);
} else {
  fail('Missing public/js/modals.js');
}

console.log('4. Checking HTML & asset entry points...');
const htmlPath = path.join(root, 'public', 'index.html');
if (fs.existsSync(htmlPath)) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (html.includes('viewport-fit=cover')) ok('index.html includes viewport-fit=cover');
  else fail('index.html missing viewport-fit=cover');
  if (html.includes('/js/app.js') && html.includes('/css/styles.css')) ok('index.html references app.js and styles.css');
  else fail('index.html missing core asset references');
} else {
  fail('Missing public/index.html');
}

console.log('5. Checking starter account credentials are removed from auth.js...');
const authPath = path.join(root, 'public', 'js', 'views', 'auth.js');
if (fs.existsSync(authPath)) {
  const auth = fs.readFileSync(authPath, 'utf8');
  if (/Starter Accounts|CHANGE_ME_ADMIN_PASSWORD|CHANGE_ME_EDITOR_PASSWORD|CHANGE_ME_VIEWER_PASSWORD/i.test(auth)) fail('auth.js still contains starter credentials');
  else ok('auth.js is free of starter credentials');
  if (auth.includes('Create Account (Viewer Only)')) ok('auth.js exposes viewer-only Create Account button');
  else fail('auth.js missing viewer-only Create Account button');
}

if (failures > 0) {
  console.error(`\nTEST SUITE FAILED: ${failures} issue(s) found.`);
  process.exit(1);
}
console.log('\nALL TESTS PASSED.');
