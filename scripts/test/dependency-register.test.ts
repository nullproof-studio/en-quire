// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
import { describe, it, expect } from 'vitest';
import {
  collectDirectDeps,
  versionLag,
  evaluatePackage,
  evaluateRuntimeCycle,
  renderRegister,
  replaceBetweenMarkers,
} from '../lib/dependency-register.mjs';

const TODAY = new Date('2026-12-11T00:00:00Z');

describe('collectDirectDeps', () => {
  const manifests = [
    {
      path: 'package.json',
      pkg: { name: 'root', devDependencies: { vitest: '^5.1.0', typescript: '^7.0.2' } },
    },
    {
      path: 'packages/en-core/package.json',
      pkg: {
        name: '@nullproof-studio/en-core',
        dependencies: { zod: '^4.6.7', '@nullproof-studio/other': '0.3.6' },
        devDependencies: { typescript: '^7.0.2' },
      },
    },
    {
      path: 'packages/en-quire/package.json',
      pkg: {
        name: '@nullproof-studio/en-quire',
        dependencies: { zod: '^4.5.0', '@nullproof-studio/en-core': '0.3.6' },
      },
    },
  ];
  const lock = {
    packages: {
      'node_modules/vitest': { version: '5.1.2' },
      'node_modules/typescript': { version: '7.0.2' },
      'node_modules/zod': { version: '4.6.7' },
    },
  };

  it('merges usage across workspaces, excluding the internal scope', () => {
    const deps = collectDirectDeps(manifests, lock, '@nullproof-studio/');
    expect(deps.map((d) => d.name)).toEqual(['typescript', 'vitest', 'zod']);
    const zod = deps.find((d) => d.name === 'zod')!;
    expect(zod.ranges).toEqual(['^4.5.0', '^4.6.7']);
    expect(zod.usedBy).toEqual(['en-core', 'en-quire']);
    expect(zod.dev).toBe(false);
    expect(zod.locked).toBe('4.6.7');
  });

  it('marks a package dev-only when no workspace needs it at runtime', () => {
    const deps = collectDirectDeps(manifests, lock, '@nullproof-studio/');
    expect(deps.find((d) => d.name === 'typescript')!.dev).toBe(true);
    expect(deps.find((d) => d.name === 'vitest')!.usedBy).toEqual(['(root)']);
  });

  it('finds versions locked under a workspace when not hoisted', () => {
    const nested = {
      packages: {
        'node_modules/typescript': { version: '7.0.2' },
        'node_modules/vitest': { version: '5.1.2' },
        'packages/en-core/node_modules/zod': { version: '4.6.7' },
        'packages/en-quire/node_modules/zod': { version: '4.5.1' },
      },
    };
    const deps = collectDirectDeps(manifests, nested, '@nullproof-studio/');
    expect(deps.find((d) => d.name === 'zod')!.locked).toBe('4.5.1 / 4.6.7');
  });

  it('reports a missing lock entry as null', () => {
    const deps = collectDirectDeps(manifests, { packages: {} }, '@nullproof-studio/');
    expect(deps[0].locked).toBeNull();
  });
});

describe('versionLag', () => {
  it('counts majors behind for >=1.0.0', () => {
    expect(versionLag('4.6.7', '4.9.0')).toBe(0);
    expect(versionLag('4.6.7', '5.0.0')).toBe(1);
    expect(versionLag('3.1.0', '6.2.0')).toBe(3);
  });

  it('treats each 0.x minor as a breaking line', () => {
    expect(versionLag('0.3.1', '0.3.9')).toBe(0);
    expect(versionLag('0.3.1', '0.5.0')).toBe(2);
    expect(versionLag('0.9.0', '1.0.0')).toBe(1);
  });

  it('never reports a negative lag (locked ahead of latest tag)', () => {
    expect(versionLag('6.0.0-beta.1', '5.9.0')).toBe(0);
  });

  it('returns null when either side is unknown', () => {
    expect(versionLag(null, '1.0.0')).toBeNull();
    expect(versionLag('1.0.0', null)).toBeNull();
  });
});

describe('evaluatePackage', () => {
  const defaults = { max_majors_behind: 1 };

  it('is ok within the default n-1 window', () => {
    const r = evaluatePackage({ name: 'x', locked: '4.0.0', latest: '5.2.0' }, { known: true }, defaults);
    expect(r.status).toBe('ok');
  });

  it('breaches when outside the default n-1 window', () => {
    const r = evaluatePackage({ name: 'x', locked: '3.0.0', latest: '5.2.0' }, { known: true }, defaults);
    expect(r.status).toBe('breach');
    expect(r.reasons.join()).toMatch(/2 majors behind/);
  });

  it('honours a per-package override (latest = 0 majors behind)', () => {
    const r = evaluatePackage(
      { name: 'x', locked: '4.0.0', latest: '5.0.0' },
      { known: true, max_majors_behind: 0 },
      defaults,
    );
    expect(r.status).toBe('breach');
  });

  it('warns when a package has no policy entry', () => {
    const r = evaluatePackage({ name: 'x', locked: '1.0.0', latest: '1.0.0' }, { known: false }, defaults);
    expect(r.status).toBe('warn');
    expect(r.reasons.join()).toMatch(/no policy entry/);
  });

  it('warns when latest could not be fetched', () => {
    const r = evaluatePackage({ name: 'x', locked: '1.0.0', latest: null }, { known: true }, defaults);
    expect(r.status).toBe('warn');
  });
});

describe('evaluateRuntimeCycle', () => {
  const opts = { warn_eol_days: 90, today: TODAY };

  it('is ok for a supported cycle far from EOL', () => {
    expect(evaluateRuntimeCycle({ cycle: '24', eol: '2028-04-30' }, opts).status).toBe('ok');
  });

  it('warns inside the EOL warning window', () => {
    const r = evaluateRuntimeCycle({ cycle: '22', eol: '2027-02-01' }, opts);
    expect(r.status).toBe('warn');
    expect(r.reasons.join()).toMatch(/EOL in 52 days/);
  });

  it('breaches once past EOL', () => {
    expect(evaluateRuntimeCycle({ cycle: '20', eol: '2026-04-30' }, opts).status).toBe('breach');
  });

  it('breaches when the cycle is unknown upstream', () => {
    expect(evaluateRuntimeCycle(null, opts).status).toBe('breach');
  });
});

describe('renderRegister', () => {
  it('renders runtime and package tables with an as-at date', () => {
    const md = renderRegister({
      asAt: '2026-12-11',
      runtimes: [
        {
          name: 'Node.js',
          usage: 'CI / Docker',
          cycle: '24',
          latestInCycle: '24.24.0',
          support: '2026-10-20',
          eol: '2028-04-30',
          lts: true,
          status: 'ok',
          reasons: [],
        },
      ],
      packages: [
        {
          name: 'zod',
          ranges: ['^4.6.7'],
          usedBy: ['en-core'],
          dev: false,
          locked: '4.6.7',
          latest: '4.7.0',
          lag: 0,
          role: 'Schema validation',
          roadmap: 'No published support policy',
          policyLabel: 'n-1',
          status: 'ok',
          reasons: [],
        },
      ],
    });
    expect(md).toContain('As at **2026-12-11**');
    expect(md).toMatch(/\| Node\.js \| CI \/ Docker \| 24 \| 24\.24\.0 \| 2026-10-20 \| 2028-04-30 \| ✅ ok \|/);
    expect(md).toMatch(/\| zod \| Schema validation \| `\^4\.6\.7` \| 4\.6\.7 \| 4\.7\.0 \| 0 \| n-1 \|/);
  });

  it('escapes pipes in free text so the table stays intact', () => {
    const md = renderRegister({
      asAt: '2026-12-11',
      runtimes: [],
      packages: [
        {
          name: 'x', ranges: ['^1.0.0'], usedBy: ['en-core'], dev: true, locked: '1.0.0',
          latest: '1.0.0', lag: 0, role: 'a | b', roadmap: '', policyLabel: 'n-1',
          status: 'ok', reasons: [],
        },
      ],
    });
    expect(md).toContain('a \\| b');
  });

  it('escapes backslashes too, so an existing "\\|" cannot break out of a cell', () => {
    const md = renderRegister({
      asAt: '2026-12-11',
      runtimes: [],
      packages: [
        {
          name: 'x', ranges: ['^1.0.0'], usedBy: ['en-core'], dev: true, locked: '1.0.0',
          latest: '1.0.0', lag: 0, role: 'a\\|b', roadmap: '', policyLabel: 'n-1',
          status: 'ok', reasons: [],
        },
      ],
    });
    // Input `a\|b` must render as `a\\\|b`: escaped backslash, then escaped pipe.
    expect(md).toContain('| a\\\\\\|b |');
  });

  it('escapes pipes in version ranges (e.g. "^1 || ^2")', () => {
    const md = renderRegister({
      asAt: '2026-12-11',
      runtimes: [],
      packages: [
        {
          name: 'x', ranges: ['^1.0.0 || ^2.0.0'], usedBy: ['en-core'], dev: true, locked: '2.0.0',
          latest: '2.0.0', lag: 0, role: 'r', roadmap: '', policyLabel: 'n-1',
          status: 'ok', reasons: [],
        },
      ],
    });
    expect(md).toContain('| `^1.0.0 \\|\\| ^2.0.0` |');
  });
});

describe('replaceBetweenMarkers', () => {
  it('replaces only the generated region', () => {
    const doc = 'intro\n<!-- register:start -->\nold\n<!-- register:end -->\noutro\n';
    expect(replaceBetweenMarkers(doc, 'new')).toBe(
      'intro\n<!-- register:start -->\nnew\n<!-- register:end -->\noutro\n',
    );
  });

  it('throws when markers are missing', () => {
    expect(() => replaceBetweenMarkers('no markers', 'x')).toThrow(/markers/);
  });
});
