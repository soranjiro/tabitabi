import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import { verifyToken, generateToken } from '../src/utils/jwt';
import { clearFirebaseCertificateCacheForTests, verifyFirebaseIdToken } from '../src/utils/firebase-token';
import { createFirebaseToken, installFirebaseCertMock } from './helpers/firebase-auth';

afterEach(() => {
  vi.restoreAllMocks();
  clearFirebaseCertificateCacheForTests();
});

describe('Authentication claim and certificate validation', () => {
  it('accepts a normally issued itinerary token', async () => {
    const secret = 'test-secret';
    expect(await verifyToken(await generateToken('book', secret), secret)).toMatchObject({ shioriId: 'book' });
  });

  it('rejects signed tokens with invalid or missing claims', async () => {
    const secret = 'test-secret';
    const now = Math.floor(Date.now() / 1000);
    const claims = { type: 'itinerary', shioriId: 'book', iat: now, exp: now + 60 };
    const key = new TextEncoder().encode(secret);
    // SignJWT preserves omitted claims; the production signing helper fills in iat.
    const signClaims = (payload: Record<string, unknown>) =>
      new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(key);
    expect(await verifyToken(await signClaims(claims), secret)).toMatchObject(claims);
    const { exp: _exp, ...withoutExp } = claims;
    const { iat: _iat, ...withoutIat } = claims;
    const invalidCases: [string, Record<string, unknown>][] = [
      ['missing exp', withoutExp],
      ['missing iat', withoutIat],
      ['non-string itinerary ID', { ...claims, shioriId: 123 }],
      ['empty itinerary ID', { ...claims, shioriId: '' }],
      ['expired', { ...claims, exp: now }],
      ['excessive lifetime', { ...claims, exp: now + 31 * 86400 }],
      ['future iat', { ...claims, iat: now + 300 }],
      ['fractional iat', { ...claims, iat: now - 0.5 }],
      ['fractional exp', { ...claims, exp: now + 60.5 }],
    ];
    for (const [label, invalid] of invalidCases) {
      expect(await verifyToken(await signClaims(invalid), secret), label).toBeNull();
    }
  });

  it('does not repeatedly refresh certificates for unrecognized keys', async () => {
    installFirebaseCertMock();
    const valid = await createFirebaseToken('user', 'user@example.com');
    expect(await verifyFirebaseIdToken(valid, 'tabitabi-test')).not.toBeNull();
    const fetchMock = vi.mocked(globalThis.fetch);
    const count = fetchMock.mock.calls.length;
    const [, payload, signature] = valid.split('.');
    const invalid = Array.from({ length: 12 }, (_, i) =>
      `${btoa(JSON.stringify({ alg: 'RS256', kid: 'unknown-' + i })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.${payload}.${signature}`);
    expect(await Promise.all(invalid.map(token => verifyFirebaseIdToken(token, 'tabitabi-test')))).toEqual(Array(12).fill(null));
    expect(fetchMock.mock.calls.length).toBe(count);
    expect(await verifyFirebaseIdToken(valid, 'tabitabi-test')).not.toBeNull();
  });
});
