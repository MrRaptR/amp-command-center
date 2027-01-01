#!/usr/bin/env node
/**
 * Automatically updates the `<!-- AUTO_FEATURES_START --> ... <!-- AUTO_FEATURES_END -->`
 * section in README.md with major / noteworthy features.
 *
 * Usage:
 *   node scripts/update-readme-features.mjs --readme README.md --add "Short description"
 *   node scripts/update-readme-features.mjs --readme README.md --from-message "feat: Add X"
 *   node scripts/update-readme-features.mjs --readme README.md --from-git
 *
 * Detected noteworthy commit prefixes:
 *   feat:, feat(...):, feature:, major:, security:, perf:, or [feature] / [major] tags.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const START_MARKER = '<!-- AUTO_FEATURES_START -->';
const END_MARKER = '<!-- AUTO_FEATURES_END -->';
const MAX_ENTRIES = 15;

const FEATURE_RE = /^(?:feat(?:\([^)]*\))?|feature|major|security|perf|breaking)(?:!)?:\s*(.+)$/i;
const TAG_RE = /\[(?:feat|feature|major|new)\]/i;
const SKIP_RE = /^(?:merge\s|chore|docs|style|refactor|test|ci|build|revert|auto-update\s+readme|update\s+readme)/i;

function parseArgs(argv) {
  const out = { add: [], fromMessage: [], fromGit: false, readme: 'README.md', date: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--readme') out.readme = argv[++i];
    else if (a === '--add') out.add.push(argv[++i]);
    else if (a === '--from-message') out.fromMessage.push(argv[++i]);
    else if (a === '--from-git') out.fromGit = true;
    else if (a === '--date') out.date = argv[++i];
    else if (a === '--limit') out.limit = Number(argv[++i] || 20);
  }
  return out;
}

function cleanFeatureText(raw) {
  return String(raw || '')
    .replace(/\[(?:feat|feature|major|new|skip ci)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFeatureFromCommit(subject) {
  const s = String(subject || '').trim();
  if (!s || SKIP_RE.test(s)) return null;
  const m = s.match(FEATURE_RE);
  if (m) return cleanFeatureText(m[1]);
  if (TAG_RE.test(s)) return cleanFeatureText(s);
  return null;
}

function normalizeKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/^\*\*[^*]+\*\*\s*[—-]\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function readExistingEntries(block) {
  return block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '));
}

function formatEntry(dateStr, text) {
  const clean = cleanFeatureText(text);
  const capped = clean.charAt(0).toUpperCase() + clean.slice(1);
  return `- **${dateStr}** — ${capped}`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const readmePath = path.resolve(args.readme);
  if (!fs.existsSync(readmePath)) {
    console.error(`README not found at ${readmePath}`);
    process.exit(1);
  }

  const content = fs.readFileSync(readmePath, 'utf8');
  const startIdx = content.indexOf(START_MARKER);
  const endIdx = content.indexOf(END_MARKER);
  if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
    console.error('README.md is missing AUTO_FEATURES_START / AUTO_FEATURES_END markers.');
    process.exit(1);
  }

  const inside = content.slice(startIdx + START_MARKER.length, endIdx).trim();
  const existing = readExistingEntries(inside);
  const seenKeys = new Set(existing.map((line) => normalizeKey(line.replace(/^-\s*/, ''))));
  const today = args.date || new Date().toISOString().slice(0, 10);

  const incoming = [];

  for (const note of args.add) {
    const clean = cleanFeatureText(note);
    if (clean) incoming.push({ date: today, text: clean });
  }

  for (const msg of args.fromMessage) {
    const extracted = extractFeatureFromCommit(msg);
    if (extracted) incoming.push({ date: today, text: extracted });
  }

  if (args.fromGit) {
    try {
      const limit = Number.isFinite(args.limit) && args.limit > 0 ? args.limit : 20;
      const out = execFileSync('git', ['log', `-${limit}`, '--pretty=format:%ad|%s', '--date=short'], {
        encoding: 'utf8',
      });
      for (const line of out.split(/\r?\n/)) {
        const sep = line.indexOf('|');
        if (sep < 0) continue;
        const dt = line.slice(0, sep).trim();
        const subj = line.slice(sep + 1).trim();
        const extracted = extractFeatureFromCommit(subj);
        if (extracted) incoming.push({ date: dt, text: extracted });
      }
    } catch {
      /* git unavailable or no commits yet */
    }
  }

  const addedLines = [];
  for (const item of incoming) {
    const key = normalizeKey(item.text);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    addedLines.push(formatEntry(item.date, item.text));
  }

  if (!addedLines.length) {
    console.log('README FEATURES: No new major features to add.');
    return;
  }

  const merged = [...addedLines, ...existing].slice(0, MAX_ENTRIES);
  const nextBlock = `${START_MARKER}\n${merged.join('\n')}\n${END_MARKER}`;
  const updated = content.slice(0, startIdx) + nextBlock + content.slice(endIdx + END_MARKER.length);
  fs.writeFileSync(readmePath, updated, 'utf8');
  console.log(`README FEATURES: Added ${addedLines.length} new entry/entries.`);
  for (const l of addedLines) console.log('  ' + l);
}

main();
