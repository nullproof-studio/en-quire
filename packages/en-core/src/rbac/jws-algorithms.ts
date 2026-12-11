// Copyright (c) 2026 Nullproof Studio. MIT License — see LICENSE
import { generateKeyPairSync } from 'node:crypto';

/**
 * JWS algorithm policy: warn, don't block.
 *
 * en-quire may trust several identity providers, some of which cannot change
 * their signing algorithm quickly. Algorithms built on curves now treated as
 * weak (P-256, secp256k1, Ed25519) therefore stay accepted when configured,
 * but are flagged loudly at startup and on first use. Strong classical and
 * post-quantum (ML-DSA) algorithms are supported and never warned about.
 *
 * Deliberately free of `jose` imports: CBOM tooling records JWS algorithm
 * literals from files importing jose as algorithms en-quire uses, and the
 * names listed here are policy, not usage.
 */

export type JwsAlgorithmStrength = 'strong' | 'weak' | 'unknown';

export interface JwsAlgorithmAssessment {
  alg: string;
  strength: JwsAlgorithmStrength;
  /** ML-DSA (FIPS 204) — resistant to cryptographically relevant quantum computers. */
  postQuantum: boolean;
  /** Why the algorithm is weak or unknown; absent for strong algorithms. */
  reason?: string;
}

const STRONG_CLASSICAL = new Set([
  'RS256', 'RS384', 'RS512',
  'PS256', 'PS384', 'PS512',
  'ES384', 'ES512',
]);

const POST_QUANTUM = new Set(['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']);

const WEAK: Record<string, string> = {
  ES256: 'ECDSA on P-256, which is now considered compromised',
  ES256K: 'ECDSA on secp256k1, a 256-bit curve in the same exposure class as P-256',
  EdDSA: 'EdDSA, almost always on Ed25519, which is now considered compromised',
  Ed25519: 'Ed25519, which is now considered compromised',
};

/** Suggested replacements, strongest-first, included in every warning. */
export const RECOMMENDED_JWS_ALGORITHMS = 'ML-DSA-65 (post-quantum), ES384, PS256 or RS256';

export function assessJwsAlgorithm(alg: string): JwsAlgorithmAssessment {
  if (POST_QUANTUM.has(alg)) return { alg, strength: 'strong', postQuantum: true };
  if (STRONG_CLASSICAL.has(alg)) return { alg, strength: 'strong', postQuantum: false };
  if (alg in WEAK) return { alg, strength: 'weak', postQuantum: false, reason: WEAK[alg] };
  return {
    alg,
    strength: 'unknown',
    postQuantum: false,
    reason: 'not recognised as an asymmetric JWS algorithm en-quire supports; tokens using it will be rejected',
  };
}

interface ProviderAlgorithms {
  issuer: string;
  algorithms: string[];
}

/** One message per weak or unknown algorithm, per provider. Empty when all are strong. */
export function jwsAlgorithmWarnings(providers: readonly ProviderAlgorithms[]): string[] {
  const warnings: string[] = [];
  for (const p of providers) {
    for (const alg of p.algorithms) {
      const a = assessJwsAlgorithm(alg);
      if (a.strength === 'weak') {
        warnings.push(
          `en-quire config: auth provider "${p.issuer}" allows weak JWS algorithm ${alg} `
            + `(${a.reason}). Tokens signed with it are still accepted so existing identity `
            + `providers keep working, but forged tokens may be possible. Move the provider to `
            + `${RECOMMENDED_JWS_ALGORITHMS} and remove ${alg} from "algorithms".`,
        );
      } else if (a.strength === 'unknown') {
        warnings.push(
          `en-quire config: auth provider "${p.issuer}" lists JWS algorithm "${alg}", which is `
            + `${a.reason}. Supported: RS*/PS*, ES384, ES512, ML-DSA-44/65/87.`,
        );
      }
    }
  }
  return warnings;
}

let mlDsaSupported: boolean | undefined;

/** Whether this Node.js runtime can verify ML-DSA signatures (probed once, then cached). */
export function runtimeSupportsMlDsa(): boolean {
  if (mlDsaSupported === undefined) {
    try {
      generateKeyPairSync('ml-dsa-44' as Parameters<typeof generateKeyPairSync>[0]);
      mlDsaSupported = true;
    } catch {
      mlDsaSupported = false;
    }
  }
  return mlDsaSupported;
}

/** Warn when ML-DSA is configured but the runtime cannot verify it (tokens would be rejected). */
export function mlDsaRuntimeWarnings(
  providers: readonly ProviderAlgorithms[],
  supportsMlDsa: () => boolean = runtimeSupportsMlDsa,
): string[] {
  const warnings: string[] = [];
  for (const p of providers) {
    const pq = p.algorithms.filter((alg) => POST_QUANTUM.has(alg));
    if (pq.length > 0 && !supportsMlDsa()) {
      warnings.push(
        `en-quire config: auth provider "${p.issuer}" allows ${pq.join(', ')}, but this Node.js `
          + `runtime (${process.version}) cannot verify ML-DSA signatures, so those tokens will be `
          + `rejected. Run en-quire on a Node.js release with ML-DSA support (e.g. the Node.js 24 `
          + `line used by CI and the Docker image).`,
      );
    }
  }
  return warnings;
}
