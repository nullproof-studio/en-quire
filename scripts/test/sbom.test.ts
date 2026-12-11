// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
import { describe, it, expect } from 'vitest';
import { promoteWorkspaceComponent, sbomFileName } from '../lib/sbom.mjs';

// Shape produced by `cyclonedx-npm -w packages/en-quire --flatten-components`
// in this monorepo: the version-less root is the subject and depends only on
// the workspace package.
function fixture() {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    metadata: {
      component: {
        type: 'application',
        name: 'en-quire-monorepo',
        'bom-ref': 'en-quire-monorepo',
        purl: 'pkg:npm/en-quire-monorepo',
      },
    },
    components: [
      {
        type: 'library',
        group: '@nullproof-studio',
        name: 'en-quire',
        version: '0.3.6',
        'bom-ref': 'en-quire-monorepo|@nullproof-studio/en-quire@0.3.6',
        purl: 'pkg:npm/%40nullproof-studio/en-quire@0.3.6',
      },
      {
        type: 'library',
        name: 'zod',
        version: '4.6.7',
        'bom-ref': 'en-quire-monorepo|zod@4.6.7',
      },
    ],
    dependencies: [
      { ref: 'en-quire-monorepo', dependsOn: ['en-quire-monorepo|@nullproof-studio/en-quire@0.3.6'] },
      {
        ref: 'en-quire-monorepo|@nullproof-studio/en-quire@0.3.6',
        dependsOn: ['en-quire-monorepo|zod@4.6.7'],
      },
      { ref: 'en-quire-monorepo|zod@4.6.7' },
    ],
  };
}

describe('promoteWorkspaceComponent', () => {
  it('makes the published package the SBOM subject', () => {
    const bom = promoteWorkspaceComponent(fixture(), {
      name: '@nullproof-studio/en-quire',
      version: '0.3.6',
      type: 'application',
    });
    expect(bom.metadata.component).toMatchObject({
      type: 'application',
      group: '@nullproof-studio',
      name: 'en-quire',
      version: '0.3.6',
      purl: 'pkg:npm/%40nullproof-studio/en-quire@0.3.6',
      'bom-ref': 'en-quire-monorepo|@nullproof-studio/en-quire@0.3.6',
    });
  });

  it('removes the package from components and drops the monorepo root', () => {
    const bom = promoteWorkspaceComponent(fixture(), {
      name: '@nullproof-studio/en-quire',
      version: '0.3.6',
      type: 'application',
    });
    expect(bom.components.map((c: { name: string }) => c.name)).toEqual(['zod']);
    expect(bom.dependencies.map((d: { ref: string }) => d.ref)).toEqual([
      'en-quire-monorepo|@nullproof-studio/en-quire@0.3.6',
      'en-quire-monorepo|zod@4.6.7',
    ]);
    expect(JSON.stringify(bom)).not.toMatch(/"ref":"en-quire-monorepo"/);
  });

  it('does not mutate its input', () => {
    const input = fixture();
    promoteWorkspaceComponent(input, { name: '@nullproof-studio/en-quire', version: '0.3.6', type: 'library' });
    expect(input).toEqual(fixture());
  });

  it('throws when the package is not a top-level component', () => {
    expect(() =>
      promoteWorkspaceComponent(fixture(), {
        name: '@nullproof-studio/en-scribe',
        version: '0.3.6',
        type: 'library',
      }),
    ).toThrow(/en-scribe@0\.3\.6 not found/);
  });

  it('throws when the version does not match (stale lockfile)', () => {
    expect(() =>
      promoteWorkspaceComponent(fixture(), {
        name: '@nullproof-studio/en-quire',
        version: '0.3.7',
        type: 'library',
      }),
    ).toThrow(/not found/);
  });
});

describe('sbomFileName', () => {
  it('uses the unscoped name and version', () => {
    expect(sbomFileName('@nullproof-studio/en-core', '0.3.6')).toBe('en-core-0.3.6.cdx.json');
    expect(sbomFileName('plain', '1.0.0')).toBe('plain-1.0.0.cdx.json');
  });
});
