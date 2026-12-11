// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
//
// Pure logic for the dependency register (no network, no filesystem), so it
// can be unit-tested. The CLI wrapper lives in scripts/dependency-register.mjs.

export const START_MARKER = '<!-- register:start -->';
export const END_MARKER = '<!-- register:end -->';

const DAY_MS = 24 * 60 * 60 * 1000;
const STATUS_RANK = { ok: 0, warn: 1, breach: 2 };
const STATUS_LABEL = { ok: '✅ ok', warn: '⚠️ warn', breach: '❌ breach' };

/** Worst of several statuses. */
export function worstStatus(...statuses) {
  return statuses.reduce((a, b) => (STATUS_RANK[b] > STATUS_RANK[a] ? b : a), 'ok');
}

/**
 * Merge the direct dependencies of every workspace manifest.
 * @param {{path: string, pkg: any}[]} manifests
 * @param {{packages?: Record<string, {version?: string}>}} lock parsed package-lock.json
 * @param {string} internalScope scope prefix to exclude (our own packages)
 */
export function collectDirectDeps(manifests, lock, internalScope) {
  const byName = new Map();
  for (const { path, pkg } of manifests) {
    const workspace = path === 'package.json' ? '(root)' : path.split('/').at(-2);
    for (const [field, dev] of [['dependencies', false], ['devDependencies', true]]) {
      for (const [name, range] of Object.entries(pkg[field] ?? {})) {
        if (name.startsWith(internalScope)) continue;
        const entry = byName.get(name)
          ?? { name, ranges: new Set(), usedBy: new Set(), locked: new Set(), dev: true };
        entry.ranges.add(range);
        // npm locks a non-hoisted copy under the workspace's own node_modules.
        const wsDir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
        const version = lock.packages?.[`${wsDir}node_modules/${name}`]?.version
          ?? lock.packages?.[`node_modules/${name}`]?.version;
        if (version) entry.locked.add(version);
        entry.usedBy.add(workspace);
        if (!dev) entry.dev = false;
        byName.set(name, entry);
      }
    }
  }
  return [...byName.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({
      name: e.name,
      ranges: [...e.ranges].sort(),
      usedBy: [...e.usedBy].sort(),
      dev: e.dev,
      // Oldest first, so lag is measured from the furthest-behind copy.
      locked: [...e.locked].sort(compareVersions).join(' / ') || null,
    }));
}

function compareVersions(a, b) {
  return a.localeCompare(b, 'en', { numeric: true });
}

function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? '');
  return m ? { major: +m[1], minor: +m[2] } : null;
}

/**
 * How many breaking release lines `locked` is behind `latest`. Below 1.0.0
 * each minor is treated as breaking (semver convention). Never negative.
 */
export function versionLag(locked, latest) {
  const a = parseVersion(locked);
  const b = parseVersion(latest);
  if (!a || !b) return null;
  const lag = a.major === 0 && b.major === 0 ? b.minor - a.minor : b.major - a.major;
  return Math.max(0, lag);
}

export function policyLabel(maxMajorsBehind) {
  return maxMajorsBehind === 0 ? 'latest' : `n-${maxMajorsBehind}`;
}

/**
 * @param {{name: string, locked: string|null, latest: string|null}} dep
 * @param {{known: boolean, max_majors_behind?: number}} policy
 * @param {{max_majors_behind: number}} defaults
 */
export function evaluatePackage(dep, policy, defaults) {
  const max = policy.max_majors_behind ?? defaults.max_majors_behind;
  const lag = versionLag(dep.locked, dep.latest);
  const reasons = [];
  let status = 'ok';
  if (!policy.known) {
    status = worstStatus(status, 'warn');
    reasons.push('no policy entry in docs/dependency-policy.yaml');
  }
  if (lag === null) {
    status = worstStatus(status, 'warn');
    reasons.push('could not determine locked or latest version');
  } else if (lag > max) {
    status = worstStatus(status, 'breach');
    reasons.push(`${lag} majors behind latest (policy ${policyLabel(max)})`);
  }
  return { status, reasons, lag, policyLabel: policyLabel(max) };
}

/**
 * @param {{cycle: string, eol: string|boolean, support?: string|boolean}|null} cycle
 *   one entry from the endoflife.date API, or null if the cycle was not found
 * @param {{warn_eol_days: number, today: Date}} opts
 */
export function evaluateRuntimeCycle(cycle, opts) {
  if (!cycle) return { status: 'breach', reasons: ['release cycle not found upstream'] };
  const reasons = [];
  let status = 'ok';
  if (typeof cycle.support === 'string' && new Date(cycle.support) < opts.today) {
    reasons.push(`active support ended ${cycle.support} (maintenance only)`);
  }
  if (typeof cycle.eol === 'string') {
    const days = Math.ceil((new Date(cycle.eol) - opts.today) / DAY_MS);
    if (days <= 0) {
      status = 'breach';
      reasons.push(`end of life since ${cycle.eol}`);
    } else if (days <= opts.warn_eol_days) {
      status = 'warn';
      reasons.push(`EOL in ${days} days`);
    }
  }
  return { status, reasons };
}

// Escape backslashes before pipes, so an input `\|` cannot turn into an
// escaped backslash followed by a live column separator.
const escapeCell = (v) => String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const cell = (v) => escapeCell(v ?? '—') || '—';
const dateCell = (v) => (typeof v === 'string' ? v : v === true ? 'yes' : '—');

export function renderRegister({ asAt, runtimes, packages }) {
  const lines = [
    `As at **${asAt}**. Generated by \`npm run deps:register\` — edit`
      + ' `docs/dependency-policy.yaml`, not this table.',
    '',
    '### Runtimes',
    '',
    '| Runtime | Used for | Cycle | Latest in cycle | Active support ends | EOL | Status | Notes |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of runtimes) {
    lines.push(
      `| ${cell(r.name)} | ${cell(r.usage)} | ${cell(r.cycle)} | ${cell(r.latestInCycle)} `
        + `| ${dateCell(r.support)} | ${dateCell(r.eol)} | ${STATUS_LABEL[r.status]} `
        + `| ${cell(r.reasons.join('; ') || '')} |`,
    );
  }
  lines.push(
    '',
    '### Packages',
    '',
    '| Package | Role | Range | Locked | Latest | Majors behind | Policy | Status | Used by | Roadmap / notes |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const p of packages) {
    const notes = [p.roadmap, ...p.reasons.map((r) => `**${r}**`)].filter(Boolean).join(' ');
    const usedBy = p.usedBy.join(', ') + (p.dev ? ' (dev)' : '');
    lines.push(
      `| ${cell(p.name)} | ${cell(p.role)} | \`${escapeCell(p.ranges.join(' / '))}\` | ${cell(p.locked)} `
        + `| ${cell(p.latest)} | ${cell(p.lag)} | ${p.policyLabel} | ${STATUS_LABEL[p.status]} `
        + `| ${cell(usedBy)} | ${cell(notes)} |`,
    );
  }
  return lines.join('\n');
}

export function replaceBetweenMarkers(doc, generated) {
  const start = doc.indexOf(START_MARKER);
  const end = doc.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`register markers ${START_MARKER} / ${END_MARKER} not found`);
  }
  return doc.slice(0, start + START_MARKER.length) + '\n' + generated + '\n' + doc.slice(end);
}
