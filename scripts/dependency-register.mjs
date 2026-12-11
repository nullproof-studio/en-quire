#!/usr/bin/env node
// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
//
// Dependency register: regenerates the tables in docs/dependencies.md from
// the workspace manifests, package-lock.json, the npm registry (latest
// versions) and endoflife.date (runtime support windows), evaluated against
// the hand-maintained policy in docs/dependency-policy.yaml.
//
//   node scripts/dependency-register.mjs            # rewrite docs/dependencies.md
//   node scripts/dependency-register.mjs --check    # also exit 1 on any breach
//   node scripts/dependency-register.mjs --stdout   # print, don't write
//
// With --check, a markdown summary of warnings/breaches is written to the
// file named by $REGISTER_SUMMARY (used by the scheduled workflow).
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import {
  collectDirectDeps,
  evaluatePackage,
  evaluateRuntimeCycle,
  renderRegister,
  replaceBetweenMarkers,
  worstStatus,
} from './lib/dependency-register.mjs';

const REGISTER_DOC = 'docs/dependencies.md';
const POLICY_FILE = 'docs/dependency-policy.yaml';
const INTERNAL_SCOPE = '@nullproof-studio/';
const NPM_REGISTRY = 'https://registry.npmjs.org';
const EOL_API = 'https://endoflife.date/api';

const args = new Set(process.argv.slice(2));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const today = new Date(new Date().toISOString().slice(0, 10));
const asAt = today.toISOString().slice(0, 10);

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function latestVersion(name) {
  try {
    return (await getJson(`${NPM_REGISTRY}/${name}/latest`)).version ?? null;
  } catch (err) {
    console.error(`warn: ${err.message}`);
    return null;
  }
}

function subdirs(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function majorOf(spec) {
  const m = /(\d+)/.exec(spec ?? '');
  return m ? m[1] : null;
}

// ---------- inputs ----------

const root = readJson('package.json');
const manifests = [
  { path: 'package.json', pkg: root },
  ...root.workspaces
    .flatMap((glob) => {
      const dir = glob.replace(/\/\*$/, '');
      return subdirs(dir).map((name) => `${dir}/${name}/package.json`);
    })
    .filter(existsSync)
    .map((path) => ({ path, pkg: readJson(path) })),
];
const lock = readJson('package-lock.json');
const policy = parseYaml(readFileSync(POLICY_FILE, 'utf8')) ?? {};
const defaults = { max_majors_behind: 1, warn_eol_days: 90, ...policy.defaults };

// ---------- runtimes ----------

async function evaluateRuntimes() {
  const rows = [];
  for (const [key, rt] of Object.entries(policy.runtimes ?? {})) {
    let cycles = [];
    try {
      cycles = await getJson(`${EOL_API}/${rt.eol_product ?? key}.json`);
    } catch (err) {
      console.error(`warn: ${err.message}`);
    }
    const targets = [];
    for (const t of rt.track ?? []) {
      let cycle = t.cycle;
      if (t.from_file) cycle = majorOf(readFileSync(t.from_file, 'utf8'));
      if (t.from_engines) cycle = majorOf(root.engines?.[t.from_engines]);
      if (cycle) targets.push({ cycle: String(cycle), usage: t.usage });
    }
    if (rt.show_current_lts) {
      const active = cycles.find(
        (c) => typeof c.lts === 'string' && new Date(c.lts) <= today
          && (c.support === true || new Date(c.support) > today),
      );
      if (active && !targets.some((t) => t.cycle === active.cycle)) {
        targets.push({ cycle: active.cycle, usage: 'Current Active LTS (upgrade target)' });
      }
    }
    for (const t of targets) {
      const c = cycles.find((x) => String(x.cycle) === t.cycle) ?? null;
      const evalResult = evaluateRuntimeCycle(c, { warn_eol_days: defaults.warn_eol_days, today });
      rows.push({
        name: rt.name ?? key,
        usage: t.usage,
        cycle: t.cycle,
        latestInCycle: c?.latest ?? null,
        support: c?.support,
        eol: c?.eol,
        ...evalResult,
      });
    }
  }
  return rows;
}

// ---------- packages ----------

async function evaluatePackages() {
  const deps = collectDirectDeps(manifests, lock, INTERNAL_SCOPE);
  const latest = await Promise.all(deps.map((d) => latestVersion(d.name)));
  return deps.map((dep, i) => {
    const p = policy.packages?.[dep.name];
    const result = evaluatePackage(
      { ...dep, latest: latest[i] },
      { known: Boolean(p), max_majors_behind: p?.max_majors_behind },
      defaults,
    );
    const roadmap = [p?.roadmap, p?.roadmap_url ? `[roadmap](${p.roadmap_url})` : null]
      .filter(Boolean)
      .join(' ');
    return { ...dep, latest: latest[i], role: p?.role ?? null, roadmap, ...result };
  });
}

// ---------- main ----------

const [runtimes, packages] = await Promise.all([evaluateRuntimes(), evaluatePackages()]);
const generated = renderRegister({ asAt, runtimes, packages });

if (args.has('--stdout')) {
  console.log(generated);
} else {
  writeFileSync(REGISTER_DOC, replaceBetweenMarkers(readFileSync(REGISTER_DOC, 'utf8'), generated));
  console.log(`wrote ${REGISTER_DOC} (as at ${asAt})`);
}

const flagged = [...runtimes.map((r) => ({ ...r, label: `${r.name} ${r.cycle}` })),
  ...packages.map((p) => ({ ...p, label: p.name }))].filter((x) => x.status !== 'ok');
const overall = worstStatus('ok', ...flagged.map((x) => x.status));

if (flagged.length) {
  const summary = [
    `Dependency register as at ${asAt}: **${overall}**`,
    '',
    ...flagged.map((x) => `- ${x.status === 'breach' ? '❌' : '⚠️'} **${x.label}**: ${x.reasons.join('; ')}`),
  ].join('\n');
  console.log('\n' + summary);
  if (process.env.REGISTER_SUMMARY) writeFileSync(process.env.REGISTER_SUMMARY, summary + '\n');
}

if (args.has('--check') && overall === 'breach') process.exit(1);
