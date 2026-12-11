#!/usr/bin/env node
// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
//
// Generates one CycloneDX SBOM per publishable workspace package, scoped to
// that package's production dependency tree as resolved by package-lock.json.
//
//   node scripts/generate-sbom.mjs [--out-dir sbom]
//
// Each SBOM is produced by @cyclonedx/cyclonedx-npm, re-rooted so the
// published package is the subject (see scripts/lib/sbom.mjs), and validated
// against the CycloneDX schema before being written. Used by release.yml,
// which attaches the files to the GitHub Release and attests them against the
// tarballs published to npm.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Validation, Spec } from '@cyclonedx/cyclonedx-library';
import { promoteWorkspaceComponent, sbomFileName } from './lib/sbom.mjs';

const SPEC_VERSION = '1.6';
const CYCLONEDX_NPM = 'node_modules/.bin/cyclonedx-npm';

const argv = process.argv.slice(2);
const outDirIdx = argv.indexOf('--out-dir');
const outDir = outDirIdx === -1 ? 'sbom' : argv[outDirIdx + 1];

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

// Publishable workspaces: packages/* that are not private. A package with a
// `bin` is shipped as an application; anything else as a library.
const workspaces = readdirSync('packages', { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join('packages', d.name, 'package.json')))
  .map((d) => ({ dir: join('packages', d.name), pkg: readJson(join('packages', d.name, 'package.json')) }))
  .filter(({ pkg }) => !pkg.private)
  .sort((a, b) => a.pkg.name.localeCompare(b.pkg.name));

const validator = new Validation.JsonStrictValidator(Spec.Version.v1dot6);
const scratch = mkdtempSync(join(tmpdir(), 'sbom-'));
mkdirSync(outDir, { recursive: true });

let failed = false;
try {
  for (const { dir, pkg } of workspaces) {
    const raw = join(scratch, 'raw.cdx.json');
    execFileSync(
      CYCLONEDX_NPM,
      [
        '--workspace', dir,
        '--omit', 'dev',
        '--flatten-components',
        '--output-reproducible',
        '--spec-version', SPEC_VERSION,
        '--output-format', 'JSON',
        '--output-file', raw,
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );

    const bom = promoteWorkspaceComponent(readJson(raw), {
      name: pkg.name,
      version: pkg.version,
      type: pkg.bin ? 'application' : 'library',
    });
    const json = JSON.stringify(bom, null, 2) + '\n';

    const errors = await validator.validate(json);
    if (errors) {
      console.error(`✗ ${pkg.name}: SBOM failed CycloneDX ${SPEC_VERSION} validation`);
      console.error(JSON.stringify(errors, null, 2));
      failed = true;
      continue;
    }

    const file = join(outDir, sbomFileName(pkg.name, pkg.version));
    writeFileSync(file, json);
    console.log(`✓ ${file} (${bom.components.length} components)`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (failed) process.exit(1);
