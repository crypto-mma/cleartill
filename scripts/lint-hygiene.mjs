import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Build forbidden patterns dynamically so this script does not contain raw forbidden tokens itself
const FORBIDDEN_LITERALS = [
  ['f', '-', 'lab', '-', 'jd'].join(''),
  ['f', '-', 'lab'].join(''),
  ['super', 'sw'].join(''),
  ['/', 'Users', '/'].join(''),
  ['WIN', '_', 'STRATEGY'].join('')
];

const FORBIDDEN_WORD_PATTERNS = [
  { name: 'disallowed commerce term', regex: new RegExp('\\b' + ['p', '2', 'p'].join('') + '\\b', 'i') }
];

const FORBIDDEN_PI_BRAND_HEX = [
  '#783a8c',
  '#593b8b',
  '#6b21a8',
  '#7c3aed',
  '#8b5cf6',
  '#9333ea',
  '#a855f7',
  '#f4b41a',
  '#d4af37',
  '#eab308',
  '#facc15'
];

const FORBIDDEN_CDN_PATTERNS = [
  /cdn\.tailwindcss\.com/i,
  /fonts\.googleapis\.com/i,
  /fonts\.gstatic\.com/i,
  /unpkg\.com/i,
  /jsdelivr\.net/i,
  /cdnjs\.cloudflare\.com/i
];

function listTrackedAndLocalFiles() {
  const files = new Set();
  try {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: ROOT,
      encoding: 'utf8'
    });
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  } catch {
    // Fallback directory walk
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'data') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.add(path.relative(ROOT, full));
      }
    };
    walk(ROOT);
  }
  return [...files].sort();
}

function checkPackageZeroDeps(violations) {
  const pkgPath = path.join(ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const depCount = Object.keys(pkg.dependencies || {}).length;
  const devDepCount = Object.keys(pkg.devDependencies || {}).length;
  if (depCount > 0 || devDepCount > 0) {
    violations.push(`package.json: must have 0 dependencies and 0 devDependencies (found ${depCount}/${devDepCount})`);
  }
}

function checkSolohostStaticRules(violations) {
  const composePath = path.join(ROOT, 'solohost', 'docker-compose.yml');
  if (fs.existsSync(composePath)) {
    const compose = fs.readFileSync(composePath, 'utf8');
    if (/:latest\b/.test(compose)) {
      violations.push('solohost/docker-compose.yml: must not use :latest image tag');
    }
    const defaultMatches = compose.match(/\$\{[A-Z0-9_]+:-[^}]*\}/g) || [];
    for (const expr of defaultMatches) {
      const defaultVal = expr.slice(expr.indexOf(':-') + 2, -1);
      if (defaultVal.includes(':')) {
        violations.push(`solohost/docker-compose.yml: colon found inside variable default "${expr}"`);
      }
    }
    if (/\b18420\b/.test(compose)) {
      violations.push('solohost/docker-compose.yml: must not collide with port 18420');
    }
  }

  const configPath = path.join(ROOT, 'solohost', 'config_options.yml');
  if (fs.existsSync(configPath)) {
    const cfg = fs.readFileSync(configPath, 'utf8');
    for (const forbiddenKey of ['placeholder', 'min', 'max']) {
      const re = new RegExp(`^\\s*${forbiddenKey}\\s*:`, 'm');
      if (re.test(cfg)) {
        violations.push(`solohost/config_options.yml: forbidden key "${forbiddenKey}:" detected`);
      }
    }
    const cfgLines = cfg.split(/\r?\n/);
    cfgLines.forEach((line, idx) => {
      const m = line.match(/^\s*default\s*:\s*(.+?)\s*$/);
      if (m && /^-?\d+(?:\.\d+)?$/.test(m[1])) {
        violations.push(
          `solohost/config_options.yml:${idx + 1}: bare numeric default (${m[1]}) must be a quoted string (default: "${m[1]}")`
        );
      }
    });
  }
}

function checkReadmeLineLinks(violations) {
  const readmePath = path.join(ROOT, 'README.md');
  if (!fs.existsSync(readmePath)) return;
  const content = fs.readFileSync(readmePath, 'utf8');
  const lines = content.split(/\r?\n/);
  const linkRe = /\]\(([^)#\s]+)#L(\d+)(?:-L(\d+))?\)/g;

  lines.forEach((line, idx) => {
    let match;
    while ((match = linkRe.exec(line)) !== null) {
      const targetRel = match[1];
      if (/^https?:\/\//i.test(targetRel)) continue;
      const startLine = Number.parseInt(match[2], 10);
      const endLine = match[3] ? Number.parseInt(match[3], 10) : startLine;
      const targetAbs = path.resolve(ROOT, targetRel);
      if (!fs.existsSync(targetAbs) || fs.statSync(targetAbs).isDirectory()) {
        violations.push(`README.md:${idx + 1}: broken line link target "${targetRel}"`);
        continue;
      }
      const totalLines = fs.readFileSync(targetAbs, 'utf8').split(/\r?\n/).length;
      if (startLine < 1 || endLine < startLine || endLine > totalLines) {
        violations.push(
          `README.md:${idx + 1}: invalid line range ${targetRel}#L${startLine}${match[3] ? `-L${endLine}` : ''} (file has ${totalLines} lines)`
        );
      }
    }
  });
}

function checkGitHistory(violations) {
  try {
    const logOut = execFileSync('git', ['log', '--format=%H|%an|%ae|%s'], {
      cwd: ROOT,
      encoding: 'utf8'
    });
    for (const line of logOut.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [hash, an, ae, subj] = line.split('|');
      if (an !== 'crypto-mma' || ae !== 'crypto-mma@users.noreply.github.com') {
        violations.push(`git log ${hash.slice(0, 7)}: author must be crypto-mma <crypto-mma@users.noreply.github.com>, got ${an} <${ae}>`);
      }
      if (subj.includes('\u2014')) {
        violations.push(`git log ${hash.slice(0, 7)}: subject contains em dash U+2014`);
      }
    }
  } catch (err) {
    violations.push(`git log check failed: ${err.message}`);
  }
}

function main() {
  const violations = [];
  const files = listTrackedAndLocalFiles();

  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) continue; // skip binary files if any
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);

    // 1. Check em dash U+2014 everywhere
    if (text.includes('\u2014')) {
      lines.forEach((line, idx) => {
        if (line.includes('\u2014')) {
          violations.push(`${rel}:${idx + 1}: contains forbidden em dash (U+2014)`);
        }
      });
    }

    // 2. Check forbidden literals (case-insensitive)
    const lowerText = text.toLowerCase();
    for (const literal of FORBIDDEN_LITERALS) {
      if (lowerText.includes(literal.toLowerCase())) {
        violations.push(`${rel}: contains forbidden token "${literal}"`);
      }
    }

    // 3. Check forbidden word patterns
    for (const { name, regex } of FORBIDDEN_WORD_PATTERNS) {
      if (regex.test(text)) {
        violations.push(`${rel}: contains ${name}`);
      }
    }

    // 4. Check Pi brand purple/gold hex colors (skip lint-hygiene.mjs itself)
    if (rel !== 'scripts/lint-hygiene.mjs') {
      for (const hex of FORBIDDEN_PI_BRAND_HEX) {
        if (lowerText.includes(hex)) {
          violations.push(`${rel}: contains forbidden Pi brand purple/gold color ${hex}`);
        }
      }
    }

    // 5. Check external CDN links in UI/receipts/server (skip lint-hygiene.mjs itself)
    if (rel !== 'scripts/lint-hygiene.mjs') {
      for (const cdnRe of FORBIDDEN_CDN_PATTERNS) {
        if (cdnRe.test(text)) {
          violations.push(`${rel}: contains forbidden external CDN reference (${cdnRe})`);
        }
      }
    }
  }

  checkPackageZeroDeps(violations);
  checkSolohostStaticRules(violations);
  checkReadmeLineLinks(violations);
  checkGitHistory(violations);

  if (violations.length > 0) {
    console.error(`HYGIENE LINT FAILED (${violations.length} violation${violations.length === 1 ? '' : 's'}):`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(`HYGIENE LINT PASSED: ${files.length} files checked, 0 violations (0 em dashes, 0 forbidden tokens, 0 Pi purple/gold hex, 0 external CDNs, 0 npm deps, valid crypto-mma git history).`);
}

main();
