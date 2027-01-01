#!/usr/bin/env node
/**
 * Quarantine -> Sanitize -> Test -> Verify -> Push to GitHub `testing` branch (default).
 * Only opens a promotion PR to `main` when `--promote` is explicitly passed.
 *
 * Usage:
 *   node scripts/publish-to-git.mjs --dry-run
 *   node scripts/publish-to-git.mjs --message "feat: Add backups tab"
 *   node scripts/publish-to-git.mjs --message "feat: Add backups tab" --promote
 *   node scripts/publish-to-git.mjs --branch quarantine --message "Stage in quarantine"
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const promote = args.includes('--promote');
const msgIdx = args.indexOf('--message');
const message = msgIdx >= 0 && args[msgIdx + 1] ? args[msgIdx + 1] : 'Testing update (sanitized)';
const brIdx = args.indexOf('--branch');
const targetBranch = brIdx >= 0 && args[brIdx + 1] ? args[brIdx + 1].trim() : 'testing';
if (targetBranch === 'main') {
  console.error('BLOCKED: Direct pushes to `main` are disabled. Push to `testing` and promote via PR after tests pass.');
  process.exit(1);
}
const featureNotes = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--feature' && args[i + 1]) featureNotes.push(args[i + 1]);
}
const repoSlug = process.env.GITHUB_REPO || 'MrRaptR/amp-command-center';
const ghBin = process.env.GH_BIN || 'gh';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..');
const stagingDir = path.join(root, '.quarantine', 'staging');

// 1. Run sanitizer + leak audit into quarantine staging directory
execFileSync(
  process.execPath,
  [path.join(root, 'scripts', 'quarantine-sanitize.mjs'), '--src', root, '--out', stagingDir, '--rules-base', root],
  { stdio: 'inherit' }
);

// 1b. Automatically record major/noteworthy features in staged README.md (including recent git history)
const featArgs = [
  path.join(root, 'scripts', 'update-readme-features.mjs'),
  '--readme', path.join(stagingDir, 'README.md'),
  '--from-git',
  '--limit', '15',
  '--from-message', message,
];
for (const note of featureNotes) {
  featArgs.push('--add', note);
}
execFileSync(process.execPath, featArgs, { stdio: 'inherit', cwd: root });

// 1c. Run automated syntax & smoke tests on staged output
execFileSync(
  process.execPath,
  [path.join(stagingDir, 'scripts', 'run-tests.mjs')],
  { stdio: 'inherit' }
);

// 1d. Re-verify staged output passes Quarantine Gate after README update
execFileSync(
  process.execPath,
  [path.join(root, 'scripts', 'quarantine-sanitize.mjs'), '--check', stagingDir, '--rules-base', root],
  { stdio: 'inherit' }
);

if (dryRun) {
  console.log('\nDRY RUN complete. Staged sanitized copy at:', stagingDir);
  process.exit(0);
}

// 2. Upload clean staged files to `quarantine` branch via GitHub API
function ghJson(ghArgs, input = null) {
  const out = execFileSync(ghBin, ghArgs, {
    input: input ? JSON.stringify(input) : undefined,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  return out.trim() ? JSON.parse(out) : {};
}

function listFiles(dir) {
  const out = [];
  function rec(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) rec(full);
      else out.push(full);
    }
  }
  rec(dir);
  return out;
}

const files = listFiles(stagingDir);
const treeItems = [];
for (const full of files) {
  const rel = path.relative(stagingDir, full).split(path.sep).join('/');
  const buf = fs.readFileSync(full);
  const blob = ghJson(['api', '-X', 'POST', `repos/${repoSlug}/git/blobs`, '--input', '-'], {
    content: buf.toString('base64'),
    encoding: 'base64',
  });
  treeItems.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
}

let parentSha;
try {
  const bRef = ghJson(['api', `repos/${repoSlug}/git/ref/heads/${targetBranch}`]);
  parentSha = bRef.object.sha;
} catch {
  const mRef = ghJson(['api', `repos/${repoSlug}/git/ref/heads/main`]);
  parentSha = mRef.object.sha;
}

const tree = ghJson(['api', '-X', 'POST', `repos/${repoSlug}/git/trees`, '--input', '-'], {
  tree: treeItems,
});
const commit = ghJson(['api', '-X', 'POST', `repos/${repoSlug}/git/commits`, '--input', '-'], {
  message,
  tree: tree.sha,
  parents: [parentSha],
  author: { name: 'MrRaptR', email: '76640844+MrRaptR@users.noreply.github.com', date: new Date().toISOString() },
  committer: { name: 'MrRaptR', email: '76640844+MrRaptR@users.noreply.github.com', date: new Date().toISOString() },
});

try {
  ghJson(['api', '-X', 'PATCH', `repos/${repoSlug}/git/refs/heads/${targetBranch}`, '--input', '-'], {
    sha: commit.sha,
    force: false,
  });
} catch {
  ghJson(['api', '-X', 'POST', `repos/${repoSlug}/git/refs`, '--input', '-'], {
    ref: `refs/heads/${targetBranch}`,
    sha: commit.sha,
  });
}

console.log(`PUSHED TO ${targetBranch.toUpperCase()}: https://github.com/${repoSlug}/commit/${commit.sha}`);

if (promote) {
  const pr = ghJson(['api', '-X', 'POST', `repos/${repoSlug}/pulls`, '--input', '-'], {
    title: `[Promote ${targetBranch} -> main] ${message}`,
    head: targetBranch,
    base: 'main',
    body: `Sanitized changes on \`${targetBranch}\` ready for review.\nBoth **Quarantine Gate** and **Syntax, Integrity & Smoke Tests** must pass green before merging into \`main\`.`,
  });
  console.log(`OPENED PR: ${pr.html_url}`);
}
