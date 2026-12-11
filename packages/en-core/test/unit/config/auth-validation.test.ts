// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig, DEFAULT_JWS_ALGORITHM } from '@nullproof-studio/en-core';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'auth-cfg-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function writeConfig(yaml: string): string {
  const path = join(dir, 'config.yaml');
  writeFileSync(path, yaml);
  return path;
}

describe('loadConfig — auth backend', () => {
  it('defaults to bearer mode when no auth block is present', () => {
    const config = loadConfig(writeConfig(`
document_roots:
  notes:
    path: .
`));
    expect(config.auth).toBeDefined();
    expect(config.auth!.mode).toBe('bearer');
    expect(config.auth!.providers).toEqual([]);
  });

  it('loads a valid oauth-external block with provider claim mapping', () => {
    const config = loadConfig(writeConfig(`
document_roots:
  notes:
    path: .
auth:
  mode: oauth-external
  resource: "https://docs.example.com/mcp"
  providers:
    - issuer: "https://idp.example.com/"
      audience: "https://docs.example.com/mcp"
      subject_claim: email
      groups_claim: groups
`));
    expect(config.auth!.mode).toBe('oauth-external');
    expect(config.auth!.resource).toBe('https://docs.example.com/mcp');
    expect(config.auth!.providers).toHaveLength(1);
    expect(config.auth!.providers[0].subject_claim).toBe('email');
    expect(config.auth!.providers[0].algorithms).toEqual(['RS256']); // defaulted
  });

  it('takes the default JWS algorithm from the constant next to the verifier', () => {
    // Declared as a literal beside jwtVerify so CBOM tooling (cdxgen) can see
    // which signature algorithm en-quire accepts by default.
    expect(DEFAULT_JWS_ALGORITHM).toBe('RS256');
  });

  it('rejects oauth-external without a resource', () => {
    const path = writeConfig(`
document_roots:
  notes:
    path: .
auth:
  mode: oauth-external
  providers:
    - issuer: "https://idp.example.com/"
      audience: "aud"
`);
    expect(() => loadConfig(path)).toThrow(/resource/i);
  });

  it('rejects oauth-external with no providers', () => {
    const path = writeConfig(`
document_roots:
  notes:
    path: .
auth:
  mode: oauth-external
  resource: "https://docs.example.com/mcp"
`);
    expect(() => loadConfig(path)).toThrow(/provider/i);
  });

  it('loads provider scopes, defaulting to none', () => {
    const config = loadConfig(writeConfig(`
document_roots:
  notes:
    path: .
auth:
  mode: oauth-external
  resource: "https://docs.example.com/mcp"
  providers:
    - issuer: "https://auth.example.com/realms/example"
      audience: "https://docs.example.com/mcp"
      scopes: ["docs:read", "docs:write"]
    - issuer: "https://idp.example.com/"
      audience: "https://docs.example.com/mcp"
`));
    expect(config.auth!.providers[0].scopes).toEqual(['docs:read', 'docs:write']);
    expect(config.auth!.providers[1].scopes).toEqual([]);
  });

  it('accepts a provider audience that differs from the resource (Entra client id)', () => {
    const config = loadConfig(writeConfig(`
document_roots:
  notes:
    path: .
auth:
  mode: oauth-external
  resource: "https://docs.example.com/mcp"
  providers:
    - issuer: "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0"
      audience: "66666666-7777-8888-9999-000000000000"
      subject_claim: oid
      roles_claim: roles
      scopes: ["api://66666666-7777-8888-9999-000000000000/docs.read"]
`));
    expect(config.auth!.providers[0].audience).toBe('66666666-7777-8888-9999-000000000000');
  });
});

describe('loadConfig — JWS algorithm policy and pinned keys', () => {
  const oauth = (providerYaml: string) => `
document_roots:
  notes:
    path: .
auth:
  mode: oauth-external
  resource: "https://docs.example.com/mcp"
  providers:
${providerYaml}
`;

  it('warns (but loads) when a provider allows weak algorithms', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const config = loadConfig(writeConfig(oauth(`
    - issuer: "https://legacy.example.com/"
      audience: "https://docs.example.com/mcp"
      algorithms: [ES256, EdDSA]
`)));
      expect(config.auth!.providers[0].algorithms).toEqual(['ES256', 'EdDSA']);
      const messages = warn.mock.calls.map((c) => String(c[0]));
      expect(messages.some((m) => /ES256/.test(m) && /legacy\.example\.com/.test(m))).toBe(true);
      expect(messages.some((m) => /EdDSA/.test(m))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not warn for strong and post-quantum algorithms', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      loadConfig(writeConfig(oauth(`
    - issuer: "https://idp.example.com/"
      audience: "https://docs.example.com/mcp"
      algorithms: [RS256, PS256, ES384, ML-DSA-65]
`)));
      const jwsWarnings = warn.mock.calls.map((c) => String(c[0])).filter((m) => /algorithm/i.test(m));
      expect(jwsWarnings).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('loads pinned keys from jwks_file, resolved relative to the config file', () => {
    writeFileSync(join(dir, 'idp-keys.json'), JSON.stringify({
      keys: [{ kty: 'RSA', kid: 'k1', alg: 'RS256', n: 'AQAB', e: 'AQAB' }],
    }));
    const config = loadConfig(writeConfig(oauth(`
    - issuer: "https://idp.example.com/"
      audience: "https://docs.example.com/mcp"
      jwks_file: idp-keys.json
`)));
    expect(config.auth!.providers[0].jwks?.keys).toHaveLength(1);
    expect(config.auth!.providers[0].jwks?.keys[0].kid).toBe('k1');
  });

  it('rejects jwks_file together with jwks_uri', () => {
    writeFileSync(join(dir, 'idp-keys.json'), JSON.stringify({ keys: [{ kty: 'RSA', n: 'AQAB', e: 'AQAB' }] }));
    expect(() => loadConfig(writeConfig(oauth(`
    - issuer: "https://idp.example.com/"
      audience: "https://docs.example.com/mcp"
      jwks_uri: "https://idp.example.com/jwks"
      jwks_file: idp-keys.json
`)))).toThrow(/jwks_file.*jwks_uri|jwks_uri.*jwks_file/);
  });

  it.each([
    ['missing', null],
    ['not JSON', 'not json'],
    ['without keys', JSON.stringify({ nope: [] })],
    ['with an empty key set', JSON.stringify({ keys: [] })],
  ])('rejects a jwks_file that is %s', (_label, content) => {
    if (content !== null) writeFileSync(join(dir, 'bad.json'), content);
    expect(() => loadConfig(writeConfig(oauth(`
    - issuer: "https://idp.example.com/"
      audience: "https://docs.example.com/mcp"
      jwks_file: bad.json
`)))).toThrow(/jwks_file/);
  });
});
