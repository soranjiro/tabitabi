import { decodeProtectedHeader, importX509, jwtVerify, type JWTPayload } from 'jose';

const FIREBASE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const DEFAULT_CACHE_SECONDS = 60 * 60;
const MIN_CERT_REFRESH_INTERVAL_MS = 60_000;
const MAX_TOKEN_LENGTH = 16_384;

type CertificateCache = {
  certificates: Record<string, string>;
  expiresAt: number;
};

let certificateCache: CertificateCache | null = null;
let certificateRefresh: Promise<Record<string, string>> | null = null;
let lastRefreshAttempt: number | null = null;

export interface FirebaseIdTokenPayload extends JWTPayload {
  sub: string;
  email: string;
  email_verified: boolean;
  auth_time: number;
}

export async function verifyFirebaseIdToken(
  token: string,
  projectId?: string,
  fetchCertificates: typeof fetch = fetch,
): Promise<FirebaseIdTokenPayload | null> {
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID is required');

  try {
    if (token.length > MAX_TOKEN_LENGTH) return null;
    const header = decodeProtectedHeader(token);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.kid.length > 128) return null;

    const certificates = await getCertificates(fetchCertificates, header.kid);
    if (!Object.hasOwn(certificates, header.kid)) return null;
    const certificate = certificates[header.kid];
    if (typeof certificate !== 'string' || !certificate) return null;

    const key = await importX509(certificate, 'RS256');
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'sub', 'auth_time'],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
    });

    const now = Math.floor(Date.now() / 1000);
    if (
      typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128 ||
      typeof payload.email !== 'string' || payload.email.length === 0 ||
      typeof payload.email_verified !== 'boolean' ||
      typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= now ||
      typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > now ||
      typeof payload.auth_time !== 'number' || payload.auth_time > now
    ) {
      return null;
    }

    return payload as FirebaseIdTokenPayload;
  } catch {
    return null;
  }
}

async function getCertificates(fetchCertificates: typeof fetch, kid: string): Promise<Record<string, string>> {
  const now = Date.now();
  const fresh = certificateCache && certificateCache.expiresAt > now ? certificateCache.certificates : null;
  if (fresh && Object.hasOwn(fresh, kid)) return fresh;
  // Coalesce concurrent refreshes and limit refresh attempts for unknown keys.
  if (certificateRefresh) return certificateRefresh;
  if (lastRefreshAttempt !== null && now - lastRefreshAttempt < MIN_CERT_REFRESH_INTERVAL_MS) {
    return fresh ?? {};
  }

  lastRefreshAttempt = now;
  certificateRefresh = (async () => {
    const response = await fetchCertificates(FIREBASE_CERTS_URL, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Unable to fetch Firebase public certificates');
    const certificates = await response.json<Record<string, string>>();
    const cacheSeconds = parseMaxAge(response.headers.get('Cache-Control')) ?? DEFAULT_CACHE_SECONDS;
    certificateCache = { certificates, expiresAt: Date.now() + cacheSeconds * 1000 };
    return certificates;
  })();
  try {
    return await certificateRefresh;
  } finally {
    certificateRefresh = null;
  }
}

function parseMaxAge(cacheControl: string | null): number | null {
  const match = cacheControl?.match(/(?:^|,)\s*max-age=(\d+)/i);
  return match ? Number(match[1]) : null;
}

export function clearFirebaseCertificateCacheForTests(): void {
  certificateCache = null;
  certificateRefresh = null;
  lastRefreshAttempt = null;
}
