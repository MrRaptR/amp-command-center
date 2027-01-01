#!/usr/bin/env node
/**
 * AMP Command Center — Quarantine Room Sanitizer & Leak Scanner
 *
 * Modes:
 *   node scripts/quarantine-sanitize.mjs --src <dir> --out <dir>   Sanitize src -> out, then audit out
 *   node scripts/quarantine-sanitize.mjs --check <dir>             Audit dir only (exit 1 if any leak found)
 *
 * Private/personal rules live ONLY in gitignored `.quarantine-rules.local.json`
 * (or env var `QUARANTINE_DENY_PATTERNS` as newline-separated regexes in CI)
 * so personal domains, names, and IDs are never committed to GitHub.
 */
import fs from 'node:fs';
import path from 'node:path';

const TEXT_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.json', '.jsonc', '.html', '.css', '.md', '.txt',
  '.yml', '.yaml', '.toml', '.conf', '.ini', '.sh', '.ps1', '.gitignore',
]);

const SKIP_DIRS = new Set(['.git', 'node_modules', '.quarantine', '.wrangler', 'data']);

const ALLOWED_EMAIL_DOMAINS = new Set(['domain.com', 'example.com', 'amp.local', 'users.noreply.github.com']);

// Generic built-in leak detectors (safe to commit to GitHub)
const GENERIC_CHECKS = [
  { id: 'private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, label: 'Private key block' },
  { id: 'github_token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, label: 'GitHub token' },
  { id: 'cf_upload_jwt', re: /\bcfwau_[A-Za-z0-9._-]{20,}\b/g, label: 'Cloudflare upload JWT' },
  { id: 'jwt_token', re: /\beyJhbGci[A-Za-z0-9._-]{20,}\b/g, label: 'JWT token' },
  { id: 'windows_user_path', re: /C:\\{1,2}Users\\{1,2}(?!<USER>|example|runner)[A-Za-z0-9._-]+/gi, label: 'Windows user path' },
  { id: 'private_lan_ip', re: /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g, label: 'Private LAN IP' },
  { id: 'wrangler_real_uuid', re: /"database_id"\s*:\s*"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/gi, label: 'Real D1 database_id in wrangler.jsonc' },
  { id: 'real_email', re: /\b[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})\b/gi, label: 'Non-example email', custom: (match) => {
    const domain = (match.split('@')[1] || '').toLowerCase();
    return !ALLOWED_EMAIL_DOMAINS.has(domain);
  }},
];

// Built-in generic scrubbers (safe to commit to GitHub)
const GENERIC_REPLACEMENTS = [
  { re: /C:\\{1,2}Users\\{1,2}(?!<USER>)[A-Za-z0-9._-]+/gi, to: 'C:\\Users\\<USER>' },
  { re: /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g, to: '127.0.0.1' },
  { re: /("database_id"\s*:\s*")([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(")/gi, to: '$1YOUR_D1_DATABASE_ID$3' },
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, to: '<REDACTED_PRIVATE_KEY>' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, to: '<REDACTED_GITHUB_TOKEN>' },
  { re: /\bcfwau_[A-Za-z0-9._-]{20,}\b/g, to: '<REDACTED_CF_JWT>' },
];

function loadLocalRules(baseDir) {
  const rulesPath = path.join(baseDir, '.quarantine-rules.local.json');
  const rules = { replacements: [], denyPatterns: [], skipFiles: [] };
  if (fs.existsSync(rulesPath)) {
    const raw = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    if (Array.isArray(raw.replacements)) rules.replacements = raw.replacements;
    if (Array.isArray(raw.denyPatterns)) rules.denyPatterns = raw.denyPatterns;
    if (Array.isArray(raw.skipFiles)) rules.skipFiles = raw.skipFiles;
  }
  if (process.env.QUARANTINE_DENY_PATTERNS) {
    const extra = process.env.QUARANTINE_DENY_PATTERNS
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    for (const pat of extra) rules.denyPatterns.push({ pattern: pat, flags: 'gi', label: 'Secret deny pattern' });
  }
  return rules;
}

function isTextFile(filePath) {
  const base = path.basename(filePath);
  if (base === '_headers' || base === '.gitignore' || base === '.env.example') return true;
  return TEXT_EXTS.has(path.extname(filePath).toLowerCase());
}

function shouldSkip(rel, skipFiles) {
  const norm = rel.split(path.sep).join('/');
  if (norm === '.quarantine-rules.local.json') return true;
  if (norm.startsWith('.env') && norm !== '.env.example') return true;
  if (norm === '.dev.vars') return true;
  return skipFiles.includes(norm);
}

function walkFiles(root) {
  const out = [];
  function rec(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) rec(full);
      else out.push(full);
    }
  }
  rec(root);
  return out;
}

function scanDirectory(dir, rules) {
  const findings = [];
  const customChecks = (rules.denyPatterns || []).map((d) => ({
    id: 'local_deny',
    re: new RegExp(d.pattern, d.flags || 'gi'),
    label: d.label || 'Personal/private value',
  }));
  const allChecks = [...GENERIC_CHECKS, ...customChecks];

  for (const full of walkFiles(dir)) {
    const rel = path.relative(dir, full).split(path.sep).join('/');
    if (shouldSkip(rel, rules.skipFiles)) continue;
    if (rel === '.quarantine-rules.example.json') continue;
    if (!isTextFile(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    const lines = text.split(/\r?\n/);

    for (const chk of allChecks) {
      for (let i = 0; i < lines.length; i++) {
        chk.re.lastIndex = 0;
        let m;
        while ((m = chk.re.exec(lines[i])) !== null) {
          if (chk.custom && !chk.custom(m[0])) continue;
          // Ignore example placeholders inside docs/config templates
          if (chk.id === 'wrangler_real_uuid' && lines[i].includes('YOUR_D1_DATABASE_ID')) continue;
          findings.push({ file: rel, line: i + 1, rule: chk.label, sample: m[0].slice(0, 60) });
        }
      }
    }
  }
  return findings;
}

function sanitizeDirectory(srcDir, outDir, rules) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const localReps = (rules.replacements || []).map((r) => ({
    re: new RegExp(r.pattern, r.flags || 'gi'),
    to: r.replace,
    label: r.label || r.pattern,
  }));

  let filesCopied = 0;
  let totalReplacements = 0;
  const touched = [];

  for (const full of walkFiles(srcDir)) {
    const rel = path.relative(srcDir, full);
    const relPosix = rel.split(path.sep).join('/');
    if (shouldSkip(relPosix, rules.skipFiles)) continue;

    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    filesCopied++;

    if (!isTextFile(full)) {
      fs.copyFileSync(full, dest);
      continue;
    }

    let text = fs.readFileSync(full, 'utf8');
    let fileHits = 0;

    if (relPosix !== '.quarantine-rules.example.json' && relPosix !== 'scripts/quarantine-sanitize.mjs') {
      for (const rep of localReps) {
        rep.re.lastIndex = 0;
        const matches = text.match(rep.re);
        if (matches?.length) {
          fileHits += matches.length;
          text = text.replace(rep.re, rep.to);
        }
      }
      for (const rep of GENERIC_REPLACEMENTS) {
        rep.re.lastIndex = 0;
        const matches = text.match(rep.re);
        if (matches?.length) {
          fileHits += matches.length;
          text = text.replace(rep.re, rep.to);
        }
      }
    }

    fs.writeFileSync(dest, text, 'utf8');
    if (fileHits > 0) {
      totalReplacements += fileHits;
      touched.push({ file: relPosix, count: fileHits });
    }
  }

  return { filesCopied, totalReplacements, touched };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--src') out.src = argv[++i];
    else if (argv[i] === '--out') out.out = argv[++i];
    else if (argv[i] === '--check') out.check = argv[++i] || '.';
    else if (argv[i] === '--rules-base') out.rulesBase = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const rulesBase = path.resolve(args.rulesBase || args.src || args.check || process.cwd());
const rules = loadLocalRules(rulesBase);

if (args.src && args.out) {
  const srcDir = path.resolve(args.src);
  const outDir = path.resolve(args.out);
  const summary = sanitizeDirectory(srcDir, outDir, rules);
  console.log(`QUARANTINE SANITIZE: ${summary.filesCopied} files staged, ${summary.totalReplacements} replacements made.`);
  for (const t of summary.touched) {
    console.log(`  - scrubbed ${t.file} (${t.count})`);
  }
  const findings = scanDirectory(outDir, rules);
  if (findings.length) {
    console.error(`\nQUARANTINE GATE FAILED: ${findings.length} leak(s) still detected in staged output:`);
    for (const f of findings.slice(0, 30)) {
      console.error(`  [BLOCK] ${f.file}:${f.line} — ${f.rule} (${f.sample})`);
    }
    process.exit(1);
  }
  console.log('QUARANTINE GATE PASSED: 0 personal/private leaks detected in staging.');
} else if (args.check) {
  const target = path.resolve(args.check);
  const findings = scanDirectory(target, rules);
  if (findings.length) {
    console.error(`QUARANTINE GATE FAILED: ${findings.length} leak(s) detected:`);
    for (const f of findings.slice(0, 40)) {
      console.error(`  [BLOCK] ${f.file}:${f.line} — ${f.rule} (${f.sample})`);
    }
    process.exit(1);
  }
  console.log(`QUARANTINE GATE PASSED: ${target} is clean (0 leaks detected).`);
} else {
  console.error('Usage:\n  node scripts/quarantine-sanitize.mjs --src <dir> --out <stagingDir>\n  node scripts/quarantine-sanitize.mjs --check <dir>');
  process.exit(2);
}
