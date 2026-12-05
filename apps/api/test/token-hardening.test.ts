import { afterEach, describe, expect, it, vi } from 'vitest';
import { sign } from '@tsndr/cloudflare-worker-jwt';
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
    for (const invalid of [
      { ...claims, exp: undefined },
      { ...claims, iat: undefined },
      { ...claims, shioriId: 123 },
      { ...claims, exp: now },
      { ...claims, exp: now + 31 * 86400 },
      { ...claims, iat: now + 1 },
    ]) {
      expect(await verifyToken(await sign(invalid, secret), secret)).toBeNull();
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
