// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
import { describe, it, expect } from 'vitest';
import {
  assessJwsAlgorithm,
  jwsAlgorithmWarnings,
  mlDsaRuntimeWarnings,
} from '@nullproof-studio/en-core';

describe('assessJwsAlgorithm', () => {
  it.each(['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES384', 'ES512'])(
    'classifies %s as strong (classical)',
    (alg) => {
      expect(assessJwsAlgorithm(alg)).toMatchObject({ alg, strength: 'strong', postQuantum: false });
    },
  );

  it.each(['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'])('classifies %s as strong and post-quantum', (alg) => {
    expect(assessJwsAlgorithm(alg)).toMatchObject({ alg, strength: 'strong', postQuantum: true });
  });

  it.each([
    ['ES256', /P-256/],
    ['ES256K', /secp256k1/],
    ['EdDSA', /Ed25519/],
    ['Ed25519', /Ed25519/],
  ])('classifies %s as weak with a reason', (alg, reason) => {
    const a = assessJwsAlgorithm(alg);
    expect(a.strength).toBe('weak');
    expect(a.reason).toMatch(reason);
  });

  it.each(['HS256', 'none', 'rs256', 'ML-DSA-99'])('classifies %s as unknown', (alg) => {
    expect(assessJwsAlgorithm(alg).strength).toBe('unknown');
  });
});

const provider = (issuer: string, algorithms: string[]) => ({ issuer, algorithms });

describe('jwsAlgorithmWarnings', () => {
  it('returns nothing when every configured algorithm is strong', () => {
    expect(
      jwsAlgorithmWarnings([
        provider('https://a.example/', ['RS256', 'ES384']),
        provider('https://b.example/', ['ML-DSA-65']),
      ]),
    ).toEqual([]);
  });

  it('warns per weak algorithm, naming the issuer, without blocking', () => {
    const warnings = jwsAlgorithmWarnings([
      provider('https://a.example/', ['RS256']),
      provider('https://b.example/', ['ES256', 'EdDSA']),
    ]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/https:\/\/b\.example\//);
    expect(warnings[0]).toMatch(/ES256/);
    expect(warnings[0]).toMatch(/still accepted/i);
    expect(warnings[0]).toMatch(/ES384|RS256|ML-DSA/);
    expect(warnings[1]).toMatch(/EdDSA/);
  });

  it('warns about unrecognised algorithms, which jose will reject', () => {
    const [w] = jwsAlgorithmWarnings([provider('https://a.example/', ['HS256'])]);
    expect(w).toMatch(/HS256/);
    expect(w).toMatch(/not recognised/i);
  });
});

describe('mlDsaRuntimeWarnings', () => {
  const pq = [provider('https://pq.example/', ['RS256', 'ML-DSA-65'])];

  it('is silent when the runtime supports ML-DSA', () => {
    expect(mlDsaRuntimeWarnings(pq, () => true)).toEqual([]);
  });

  it('is silent when no provider uses ML-DSA', () => {
    expect(mlDsaRuntimeWarnings([provider('https://a.example/', ['RS256'])], () => false)).toEqual([]);
  });

  it('warns when ML-DSA is configured but the Node.js runtime lacks it', () => {
    const [w] = mlDsaRuntimeWarnings(pq, () => false);
    expect(w).toMatch(/ML-DSA-65/);
    expect(w).toMatch(/https:\/\/pq\.example\//);
    expect(w).toMatch(/Node\.js/);
  });
});
