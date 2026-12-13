#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Dynamically assembled hygiene patterns so this public script contains zero literal banned tokens or PII
const EXPECTED_AUTHOR = ['crypto', '-', 'mma'].join('');
const EXPECTED_EMAIL = [EXPECTED_AUTHOR, '@', 'users.noreply.github.com'].join('');

const BANNED_LITERALS = [
  ['f', '-', 'lab', '-', 'jd'].join(''),
  ['f', '-', 'lab'].join(''),
  ['super', 'sw'].join(''),
  ['/', 'Users', '/'].join(''),
  ['WIN', '_', 'STRATEGY'].join('')
];

const BANNED_WORD_PATTERNS = [
  { label: 'disallowed commerce term', regex: new RegExp('\\b' + ['p', '2', 'p'].join('') + '\\b', 'i') }
];

const PERSONAL_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@(?:gmail|naver|kakao|daum|hanmail|hotmail|outlook|yahoo)\.[A-Za-z]{2,}\b/i;
const HYPOTHESIS_TAG = ['(', '\uac00\uc124', ')'].join('');
const EM_DASH = '\u2014';

function buildExtraDenyList() {
  const raw = process.env.SUBMIT_CHECK_EXTRA_DENY || '';
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length >= 2);
}

function parseCliArgs(argv) {
  const opts = {
    strictFinal: false,
    videoFile: null,
    srtFile: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--strict-final') {
      opts.strictFinal = true;
    } else if (arg === '--video-file' && argv[i + 1]) {
      opts.videoFile = argv[i + 1];
      i += 1;
    } else if (arg === '--srt-file' && argv[i + 1]) {
      opts.srtFile = argv[i + 1];
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/submit-check.mjs [--strict-final] [--video-file <path>] [--srt-file <path>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

function parseScalar(rawValue) {
  const v = rawValue.trim();
  if (v === '' || v === 'null' || v === '~') return null;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  if (/^-?\d+(?:\.\d+)?$/.test(v)) {
    return Number(v);
  }
  return v;
}

function parseSimpleYaml(content) {
  const root = {};
  const stack = [{ indent: -1, obj: root }];
  const lines = content.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.search(/\S/);
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].obj;

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`submission.yaml:${idx + 1}: invalid YAML line "${trimmed}"`);
    }

    const key = trimmed.slice(0, colonIdx).trim();
    const rest = trimmed.slice(colonIdx + 1).trim();

    if (rest === '') {
      const child = {};
      parent[key] = child;
      stack.push({ indent, obj: child });
    } else {
      parent[key] = parseScalar(rest);
    }
  }
  return root;
}

function isHttpsUrl(value) {
  return typeof value === 'string' && /^https:\/\/[^\s]+$/i.test(value);
}

async function fetchWithRetry(url, init = {}, { retries = 3, timeoutMs = 25000 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        ...init,
        redirect: 'follow',
        credentials: 'omit',
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.status === 200 || attempt === retries) {
        return res;
      }
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
      if (attempt === retries) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
  throw lastError || new Error(`Failed fetching ${url}`);
}

function listTrackedFiles() {
  const out = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
}

function scanTextForLeaks(text, sourceLabel, extraDeny, errors) {
  if (text.includes(EM_DASH)) {
    errors.push(`${sourceLabel}: contains forbidden em dash (U+2014)`);
  }
  const lower = text.toLowerCase();
  for (const token of BANNED_LITERALS) {
    if (lower.includes(token.toLowerCase())) {
      errors.push(`${sourceLabel}: contains forbidden token "${token}"`);
    }
  }
  for (const extra of extraDeny) {
    if (lower.includes(extra.toLowerCase())) {
      errors.push(`${sourceLabel}: contains blocked extra token`);
    }
  }
  for (const { label, regex } of BANNED_WORD_PATTERNS) {
    if (regex.test(text)) {
      errors.push(`${sourceLabel}: contains ${label}`);
    }
  }
  const emailMatch = text.match(PERSONAL_EMAIL_RE);
  if (emailMatch) {
    errors.push(`${sourceLabel}: contains disallowed personal email domain (${emailMatch[0].split('@')[1]})`);
  }
}

function checkContract(sub, errors, notes) {
  if (sub.schema_version !== 2) {
    errors.push(`submission.yaml: schema_version must be 2 (got ${sub.schema_version})`);
  }
  if (!sub.competition || !sub.competition.name || !isHttpsUrl(sub.competition.url) || !isHttpsUrl(sub.competition.portal_url)) {
    errors.push('submission.yaml: competition name, url, and portal_url must be valid');
  }
  if (sub.solohost_app_id !== 'jdaiaiaiai/cleartill') {
    errors.push(`submission.yaml: solohost_app_id must be "jdaiaiaiai/cleartill" (got "${sub.solohost_app_id}")`);
  }
  if (!isHttpsUrl(sub.public_repo)) {
    errors.push('submission.yaml: public_repo must be a valid https:// URL');
  }
  if (!sub.live_preview || !isHttpsUrl(sub.live_preview.url) || !isHttpsUrl(sub.live_preview.healthz_url)) {
    errors.push('submission.yaml: live_preview.url and live_preview.healthz_url must be valid https:// URLs');
  }
  if (!sub.ghcr_image || typeof sub.ghcr_image.ref !== 'string' || !sub.ghcr_image.ref.startsWith('ghcr.io/')) {
    errors.push('submission.yaml: ghcr_image.ref must be a valid ghcr.io image reference');
  }
  if (!sub.demo_video || typeof sub.demo_video.max_duration_sec !== 'number' || sub.demo_video.max_duration_sec > 180) {
    errors.push('submission.yaml: demo_video.max_duration_sec must be <= 180');
  }
  if (!sub.privacy_terms || !isHttpsUrl(sub.privacy_terms.privacy_url) || !isHttpsUrl(sub.privacy_terms.terms_url)) {
    errors.push('submission.yaml: privacy_terms.privacy_url and terms_url must be valid https:// URLs');
  }
  if (!sub.benchmark || !sub.benchmark.results_file || !sub.benchmark.readme_file) {
    errors.push('submission.yaml: benchmark.results_file and readme_file are required');
  }
  if (errors.length === 0) {
    notes.push('Pillar 1 [PASS]: submission.yaml v2 contract validated (all required Pi Next fields present).');
  }
}

async function checkGhcrAnonymousPull(imageRef, errors, notes) {
  const match = /^ghcr\.io\/([^:]+):([^\s]+)$/.exec(imageRef);
  if (!match) {
    errors.push(`GHCR: invalid image ref "${imageRef}"`);
    return;
  }
  const [, repoPath, tag] = match;
  try {
    const tokenUrl = `https://ghcr.io/token?scope=repository:${repoPath}:pull`;
    const tokenRes = await fetchWithRetry(tokenUrl, { method: 'GET' });
    if (tokenRes.status !== 200) {
      errors.push(`GHCR anonymous token request returned HTTP ${tokenRes.status}`);
      return;
    }
    const tokenJson = await tokenRes.json();
    if (!tokenJson.token) {
      errors.push('GHCR anonymous token response missing token field');
      return;
    }

    const manifestUrl = `https://ghcr.io/v2/${repoPath}/manifests/${tag}`;
    const accept = [
      'application/vnd.oci.image.index.v1+json',
      'application/vnd.docker.distribution.manifest.list.v2+json',
      'application/vnd.oci.image.manifest.v1+json',
      'application/vnd.docker.distribution.manifest.v2+json'
    ].join(', ');
    const manRes = await fetchWithRetry(manifestUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenJson.token}`,
        Accept: accept
      }
    });
    if (manRes.status !== 200) {
      errors.push(`GHCR manifest pull for ${imageRef} returned HTTP ${manRes.status}`);
      return;
    }
    const contentType = manRes.headers.get('content-type') || '';
    const manifestJson = await manRes.json();
    const isIndex = Array.isArray(manifestJson.manifests) && manifestJson.manifests.length > 0;
    const arches = isIndex
      ? manifestJson.manifests
          .map((m) => (m.platform && m.platform.os === 'linux' ? `${m.platform.os}/${m.platform.architecture}` : null))
          .filter(Boolean)
      : [];
    if (!isIndex || arches.length < 2) {
      errors.push(`GHCR ${imageRef}: expected multi-arch OCI index or manifest list, got ${contentType} (${arches.join(', ') || 'single'})`);
      return;
    }
    notes.push(`GHCR [PASS]: anonymous OCI pull HTTP 200 for ${imageRef} (${contentType}, platforms: ${arches.join(', ')}).`);
  } catch (err) {
    errors.push(`GHCR anonymous pull check failed for ${imageRef}: ${err.message}`);
  }
}

async function checkHttpAccessibility(sub, opts, errors, notes) {
  const targets = [
    { label: 'public_repo', url: sub.public_repo },
    { label: 'live_preview.url', url: sub.live_preview.url },
    { label: 'live_preview.healthz_url', url: sub.live_preview.healthz_url },
    { label: 'privacy_terms.privacy_url', url: sub.privacy_terms.privacy_url },
    { label: 'privacy_terms.terms_url', url: sub.privacy_terms.terms_url }
  ];
  if (isHttpsUrl(sub.privacy_terms.repo_privacy_url)) {
    targets.push({ label: 'privacy_terms.repo_privacy_url', url: sub.privacy_terms.repo_privacy_url });
  }
  if (isHttpsUrl(sub.privacy_terms.repo_terms_url)) {
    targets.push({ label: 'privacy_terms.repo_terms_url', url: sub.privacy_terms.repo_terms_url });
  }

  for (const target of targets) {
    try {
      const res = await fetchWithRetry(target.url, { method: 'GET' });
      if (res.status !== 200) {
        errors.push(`HTTP check failed for ${target.label} (${target.url}): expected 200, got ${res.status}`);
      } else if (target.label === 'live_preview.healthz_url') {
        const body = await res.json();
        if (!body || body.ok !== true) {
          errors.push(`Healthz check failed (${target.url}): expected JSON { ok: true }`);
        } else {
          notes.push(`HTTP [PASS]: ${target.label} -> 200 (service=${body.service}, version=${body.version}, db=${body.db})`);
        }
      } else {
        notes.push(`HTTP [PASS]: ${target.label} -> 200 (${target.url})`);
      }
    } catch (err) {
      errors.push(`HTTP check error for ${target.label} (${target.url}): ${err.message}`);
    }
  }

  await checkGhcrAnonymousPull(sub.ghcr_image.ref, errors, notes);

  const demoUrl = typeof sub.demo_video.url === 'string' ? sub.demo_video.url.trim() : '';
  if (isHttpsUrl(demoUrl)) {
    try {
      const res = await fetchWithRetry(demoUrl, { method: 'GET' });
      if (res.status !== 200) {
        errors.push(`HTTP check failed for demo_video.url (${demoUrl}): expected 200, got ${res.status}`);
      } else {
        notes.push(`HTTP [PASS]: demo_video.url -> 200 (${demoUrl})`);
      }
    } catch (err) {
      errors.push(`HTTP check error for demo_video.url (${demoUrl}): ${err.message}`);
    }
  } else if (opts.strictFinal) {
    errors.push('demo_video.url is empty/pending under --strict-final mode');
  } else {
    notes.push(`[PENDING]: demo_video.url is pending YouTube upload (status=${sub.demo_video.status || 'pending'}). Pass --strict-final once uploaded.`);
  }
}

function checkHygieneAndGitHistory(extraDeny, errors, notes) {
  const files = listTrackedFiles();
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) continue;
    const text = buf.toString('utf8');
    scanTextForLeaks(text, rel, extraDeny, errors);

    if (/\.(?:md|ya?ml|txt)$/i.test(rel) && text.includes(HYPOTHESIS_TAG)) {
      errors.push(`${rel}: contains forbidden placeholder tag`);
    }
  }

  const logOut = execFileSync('git', ['log', '--format=%H|%an|%ae|%cn|%ce|%s'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  let commitCount = 0;
  for (const line of logOut.split(/\r?\n/)) {
    if (!line.trim()) continue;
    commitCount += 1;
    const [hash, an, ae, cn, ce, ...subjParts] = line.split('|');
    const subj = subjParts.join('|');
    const shortHash = hash.slice(0, 7);
    if (an !== EXPECTED_AUTHOR || ae !== EXPECTED_EMAIL) {
      errors.push(`git log ${shortHash}: author must be ${EXPECTED_AUTHOR} <${EXPECTED_EMAIL}>, got ${an} <${ae}>`);
    }
    if (cn !== EXPECTED_AUTHOR || ce !== EXPECTED_EMAIL) {
      errors.push(`git log ${shortHash}: committer must be ${EXPECTED_AUTHOR} <${EXPECTED_EMAIL}>, got ${cn} <${ce}>`);
    }
    scanTextForLeaks(subj, `git log ${shortHash} subject`, extraDeny, errors);
  }

  notes.push(`Pillar 3 [PASS]: Scanned ${files.length} tracked files and ${commitCount} commits for leaks, em dashes, and author identity.`);
}

function formatWithCommas(num) {
  return String(num).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function checkBenchmarkParity(sub, errors, notes) {
  const benchPath = path.resolve(ROOT, sub.benchmark.results_file);
  const readmePath = path.resolve(ROOT, sub.benchmark.readme_file);
  if (!fs.existsSync(benchPath)) {
    errors.push(`Benchmark file not found: ${sub.benchmark.results_file}`);
    return;
  }
  if (!fs.existsSync(readmePath)) {
    errors.push(`README file not found: ${sub.benchmark.readme_file}`);
    return;
  }

  const bench = JSON.parse(fs.readFileSync(benchPath, 'utf8'));
  const readme = fs.readFileSync(readmePath, 'utf8');
  const census = bench.mainnet_payment_census || {};
  const replay = bench.simulated_replay_benchmark || {};

  const yamlToBenchChecks = [
    ['unique_native_payments', census.unique_native_payments],
    ['memo_none_count', census.memo_none_count],
    ['memo_none_pct', census.memo_none_pct],
    ['memo_present_count', census.memo_present_count],
    ['memo_present_pct', census.memo_present_pct],
    ['pages_fetched', census.pages_fetched],
    ['dust_count', census.dust_count],
    ['spam_memo_count', census.spam_memo_count],
    ['page_latency_p50_ms', census.page_latency_p50_ms],
    ['page_latency_p95_ms', census.page_latency_p95_ms],
    ['simulated_total_scenarios', replay.total_scenarios],
    ['simulated_passed_scenarios', replay.passed_scenarios],
    ['simulated_accuracy_pct', replay.accuracy_pct],
    ['simulated_false_approvals', replay.false_approvals],
    ['simulated_receipts_sha256_verified', replay.receipts_sha256_verified],
    ['simulated_p50_ms', replay.p50_ms],
    ['simulated_p95_ms', replay.p95_ms]
  ];

  for (const [yamlKey, benchVal] of yamlToBenchChecks) {
    if (sub.benchmark[yamlKey] !== benchVal) {
      errors.push(`Benchmark parity mismatch: submission.yaml benchmark.${yamlKey}=${sub.benchmark[yamlKey]} != bench/results.json (${benchVal})`);
    }
  }

  const readmeRequiredTokens = [
    { label: 'unique_native_payments', candidates: [formatWithCommas(census.unique_native_payments), String(census.unique_native_payments)] },
    { label: 'memo_none_count', candidates: [formatWithCommas(census.memo_none_count), String(census.memo_none_count)] },
    { label: 'memo_none_pct', candidates: [`${census.memo_none_pct}%`] },
    { label: 'memo_present_count', candidates: [String(census.memo_present_count)] },
    { label: 'memo_present_pct', candidates: [`${census.memo_present_pct}%`] },
    { label: 'page_latency_p50_ms', candidates: [`${census.page_latency_p50_ms} ms`] },
    { label: 'page_latency_p95_ms', candidates: [`${census.page_latency_p95_ms} ms`] },
    { label: 'simulated_passed', candidates: [`${replay.passed_scenarios} / ${replay.total_scenarios}`] },
    { label: 'simulated_false_approvals', candidates: [`${replay.false_approvals} / ${replay.total_scenarios}`] },
    { label: 'simulated_p50_ms', candidates: [`${replay.p50_ms} ms`] },
    { label: 'simulated_p95_ms', candidates: [`${replay.p95_ms} ms`] },
    { label: 'receipts_sha256_verified', candidates: [`${replay.receipts_sha256_verified}/${replay.receipts_sha256_verified}`] }
  ];

  for (const item of readmeRequiredTokens) {
    const ok = item.candidates.some((token) => readme.includes(token));
    if (!ok) {
      errors.push(`README.md parity mismatch: missing ${item.label} (${item.candidates.join(' or ')})`);
    }
  }

  notes.push(
    `Pillar 4 [PASS]: README.md, submission.yaml, and bench/results.json numeric parity verified ` +
    `(n=${census.unique_native_payments}, no-memo=${census.memo_none_pct}%, replay=${replay.passed_scenarios}/${replay.total_scenarios}, 0 placeholder tags).`
  );
}

function parseSrtEndSeconds(srtContent) {
  const tsRe = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/g;
  let maxEnd = 0;
  let cueCount = 0;
  let m;
  while ((m = tsRe.exec(srtContent)) !== null) {
    cueCount += 1;
    const endSec = Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000;
    if (endSec > maxEnd) maxEnd = endSec;
  }
  return { cueCount, maxEnd };
}

function checkLocalVideoAndSrt(sub, opts, extraDeny, errors, notes) {
  const maxDur = sub.demo_video.max_duration_sec || 180;

  if (opts.videoFile) {
    if (!fs.existsSync(opts.videoFile)) {
      errors.push(`Local video file not found: ${opts.videoFile}`);
    } else {
      try {
        const probeOut = execFileSync(
          'ffprobe',
          ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', opts.videoFile],
          { encoding: 'utf8' }
        );
        const probe = JSON.parse(probeOut);
        const vStream = (probe.streams || []).find((s) => s.codec_type === 'video');
        const aStream = (probe.streams || []).find((s) => s.codec_type === 'audio');
        const dur = Number(probe.format && probe.format.duration);

        if (!vStream) {
          errors.push('Local video: missing video stream');
        } else {
          if (vStream.width !== 1920 || vStream.height !== 1080) {
            errors.push(`Local video: expected 1920x1080, got ${vStream.width}x${vStream.height}`);
          }
          if (vStream.codec_name !== 'h264') {
            errors.push(`Local video: expected h264 codec, got ${vStream.codec_name}`);
          }
        }
        if (!aStream) {
          errors.push('Local video: missing audio stream');
        } else {
          if (aStream.codec_name !== 'aac') {
            errors.push(`Local video: expected aac audio codec, got ${aStream.codec_name}`);
          }
          if (Number(aStream.sample_rate) !== 48000) {
            errors.push(`Local video: expected 48000 Hz audio, got ${aStream.sample_rate}`);
          }
          if (Number(aStream.channels) !== 2) {
            errors.push(`Local video: expected 2 audio channels (stereo), got ${aStream.channels}`);
          }
        }
        if (!Number.isFinite(dur) || dur <= 0 || dur > maxDur) {
          errors.push(`Local video: duration ${dur}s must be > 0 and <= ${maxDur}s`);
        }

        const tagsJson = JSON.stringify((probe.format && probe.format.tags) || {});
        scanTextForLeaks(tagsJson, 'local video metadata tags', extraDeny, errors);

        notes.push(
          `Video [PASS]: ${vStream ? `${vStream.width}x${vStream.height} ${vStream.codec_name}` : 'no-video'}, ` +
          `${aStream ? `${aStream.codec_name} ${aStream.sample_rate}Hz ${aStream.channels}ch` : 'no-audio'}, ` +
          `duration=${Number.isFinite(dur) ? dur.toFixed(2) : 'unknown'}s (<= ${maxDur}s).`
        );
      } catch (err) {
        errors.push(`Local video ffprobe check failed: ${err.message}`);
      }
    }
  }

  if (opts.srtFile) {
    if (!fs.existsSync(opts.srtFile)) {
      errors.push(`Local SRT file not found: ${opts.srtFile}`);
    } else {
      const srtText = fs.readFileSync(opts.srtFile, 'utf8');
      scanTextForLeaks(srtText, 'local SRT file', extraDeny, errors);
      if (srtText.includes(HYPOTHESIS_TAG)) {
        errors.push('Local SRT file: contains forbidden placeholder tag');
      }
      const { cueCount, maxEnd } = parseSrtEndSeconds(srtText);
      if (cueCount === 0) {
        errors.push('Local SRT file: no valid subtitle cues found');
      }
      if (maxEnd > maxDur) {
        errors.push(`Local SRT file: last cue ends at ${maxEnd.toFixed(2)}s (> ${maxDur}s)`);
      }
      notes.push(`SRT [PASS]: ${cueCount} cues, ends at ${maxEnd.toFixed(2)}s, 0 em dashes, 0 banned tokens.`);
    }
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const extraDeny = buildExtraDenyList();
  const errors = [];
  const notes = [];

  const subPath = path.join(ROOT, 'submission.yaml');
  if (!fs.existsSync(subPath)) {
    console.error('SUBMIT-CHECK FAILED: submission.yaml not found at repo root.');
    process.exit(1);
  }
  const sub = parseSimpleYaml(fs.readFileSync(subPath, 'utf8'));

  checkContract(sub, errors, notes);
  await checkHttpAccessibility(sub, opts, errors, notes);
  checkHygieneAndGitHistory(extraDeny, errors, notes);
  checkBenchmarkParity(sub, errors, notes);
  checkLocalVideoAndSrt(sub, opts, extraDeny, errors, notes);

  for (const line of notes) {
    console.log(line);
  }

  if (errors.length > 0) {
    console.error(`\nSUBMIT-CHECK FAILED (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log('\nSUBMIT-CHECK PASSED: All 4 v2 submission pillars verified with 0 errors.');
}

main().catch((err) => {
  console.error(`SUBMIT-CHECK FATAL: ${err.message}`);
  process.exit(1);
});
