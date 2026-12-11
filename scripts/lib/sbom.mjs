// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
//
// Pure helpers for scripts/generate-sbom.mjs (no I/O), unit-tested.

/**
 * cyclonedx-npm run against a single workspace (`-w packages/<pkg>`) names the
 * monorepo root as the BOM subject, with the workspace package as an ordinary
 * component that the root depends on. Consumers expect the published package
 * to be the subject, so promote it to `metadata.component` and drop the
 * (private, unversioned) root entirely.
 *
 * Requires `--flatten-components` output, so the package is top-level.
 *
 * @param {any} bom parsed CycloneDX JSON
 * @param {{name: string, version: string, type: 'application'|'library'}} pkg
 */
export function promoteWorkspaceComponent(bom, pkg) {
  const out = structuredClone(bom);
  const [group, name] = pkg.name.startsWith('@') ? pkg.name.split('/') : [undefined, pkg.name];
  const idx = out.components.findIndex(
    (c) => c.name === name && c.group === group && c.version === pkg.version,
  );
  if (idx === -1) throw new Error(`${pkg.name}@${pkg.version} not found among top-level BOM components`);

  const rootRef = out.metadata.component['bom-ref'];
  const [component] = out.components.splice(idx, 1);
  out.metadata.component = { ...component, type: pkg.type };
  out.dependencies = (out.dependencies ?? []).filter((d) => d.ref !== rootRef);
  return out;
}

export function sbomFileName(name, version) {
  return `${name.split('/').at(-1)}-${version}.cdx.json`;
}
