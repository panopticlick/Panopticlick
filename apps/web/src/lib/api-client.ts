/**
 * API Client for Panopticlick
 *
 * Handles all communication with the backend API.
 * Supports both local development and production environments.
 */

import type {
  FingerprintPayload,
  NetworkIntelligence,
  OptOutResponse,
  RTBSimulateResponse,
  ScanStartResponse,
  ValuationReport,
} from '@panopticlick/types';
import { getConsent } from './consent';
import type { CoreSignals } from './core-signals';

// Types not exported from @panopticlick/types - defined locally
interface ComparisonStats {
  uniqueness: number;
  percentile: number;
  similarCount: number;
  totalScans: number;
  componentComparisons: Record<
    string,
    {
      uniqueness: number;
      percentile: number;
      commonValue: boolean;
    }
  >;
}

export interface AIChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AIChatContext {
  entropyBits?: number;
  averageCPM?: number;
  defenseScore?: number;
  personas?: string[];
  /** Legacy worker fields kept during the rolling deployment. */
  entropy?: number;
  uniqueness?: string;
  trackers?: number;
}

export interface AIChatResponse {
  success: boolean;
  message: {
    id?: string;
    role: 'assistant';
    content: string;
  };
  meta?: { fallback?: boolean };
}

// API Configuration
// Support both legacy and current env names for API base
const ENV_BASE =
  process.env.NEXT_PUBLIC_API_URL || process.env.NEXT_PUBLIC_API_BASE_URL;

const API_CONFIG = {
  development: {
    baseUrl: ENV_BASE || 'http://localhost:8787',
    timeout: 30000,
  },
  production: {
    baseUrl: ENV_BASE || 'https://api.panopticlick.org',
    timeout: 30000,
  },
} as const;

// Determine environment
const ENV =
  process.env.NODE_ENV === 'production' ? 'production' : 'development';
const config = API_CONFIG[ENV];

/**
 * API Error class with typed error codes
 */
export class APIError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
    public details?: unknown,
    public retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'APIError';
  }

  static fromResponse(
    response: Response,
    data?: {
      error?: string | { code?: string; message?: string };
      code?: string;
      message?: string;
    },
  ) {
    const nestedError =
      data?.error && typeof data.error === 'object' ? data.error : undefined;
    const retryAfter = Number(response.headers.get('retry-after'));

    return new APIError(
      nestedError?.message ||
        (typeof data?.error === 'string' ? data.error : undefined) ||
        data?.message ||
        response.statusText ||
        'Unknown error',
      nestedError?.code || data?.code || 'UNKNOWN_ERROR',
      response.status,
      data,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    );
  }
}

/**
 * Session ownership token issued by /v1/scan/start.
 *
 * Session-scoped endpoints (privacy export, consent, opt-out, scan status)
 * reject requests without it, so we keep the most recent token paired with the
 * session it belongs to and never send it for a different session.
 */
const SESSION_TOKEN_KEY = 'panopticlick:sessionToken';

interface SessionTokenRecord {
  sessionId: string;
  token: string;
}

let cachedSessionToken: SessionTokenRecord | null = null;

export function storeSessionToken(sessionId: string, token: string): void {
  cachedSessionToken = { sessionId, token };
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SESSION_TOKEN_KEY,
      JSON.stringify(cachedSessionToken),
    );
  } catch {
    // Storage unavailable — the in-memory copy still covers this page view
  }
}

export function getSessionToken(sessionId: string): string | null {
  if (cachedSessionToken?.sessionId === sessionId)
    return cachedSessionToken.token;
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(SESSION_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionTokenRecord>;
    if (parsed.sessionId === sessionId && typeof parsed.token === 'string' && parsed.token.trim()) {
      cachedSessionToken = { sessionId, token: parsed.token };
      return parsed.token;
    }
  } catch {
    // Malformed entry — treat as no token
  }
  return null;
}

export function clearSessionToken(sessionId?: string): void {
  if (!sessionId || cachedSessionToken?.sessionId === sessionId) cachedSessionToken = null;
  if (typeof window === 'undefined') return;
  try {
    if (sessionId) {
      const raw = window.localStorage.getItem(SESSION_TOKEN_KEY);
      if (!raw || JSON.parse(raw)?.sessionId !== sessionId) return;
    }
    window.localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // Nothing to clean up
  }
}

function sessionHeaders(sessionId: string): Record<string, string> {
  const token = getSessionToken(sessionId);
  return token ? { 'X-Session-Token': token } : {};
}

/**
 * Request options for API calls
 */
interface RequestOptions {
  timeout?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * Make a fetch request with timeout and error handling
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit & { timeout?: number } = {},
): Promise<Response> {
  const { timeout = config.timeout, ...fetchOptions } = options;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(url, {
      ...fetchOptions,
      signal: options.signal || controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Make an API request
 */
async function apiRequest<T>(
  endpoint: string,
  options: RequestInit & RequestOptions = {},
): Promise<T> {
  const url = `${config.baseUrl}${endpoint}`;

  const headers: HeadersInit = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  let response: Response;

  try {
    response = await fetchWithTimeout(url, {
      ...options,
      headers,
    });
  } catch (error) {
    // Normalize network and timeout errors
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new APIError('Request timed out', 'TIMEOUT', 408, error);
    }

    throw new APIError(
      'Unable to reach Panopticlick API. Falling back to local mode.',
      'API_UNAVAILABLE',
      0,
      error,
    );
  }

  const needsReceipt = endpoint === '/v1/privacy/opt-out' || endpoint.startsWith('/v1/scan/');
  if (needsReceipt && response.ok && response.status !== 200) {
    throw new APIError('Request was not confirmed', 'INVALID_RESPONSE', response.status);
  }

  // Handle non-JSON responses
  const contentType = response.headers.get('content-type');
  if (!contentType?.includes('application/json')) {
    if (!response.ok) {
      throw new APIError(
        'Server returned non-JSON response',
        'INVALID_RESPONSE',
        response.status,
      );
    }
    return {} as T;
  }

  const data = await response.json();

  if (!response.ok) {
    throw APIError.fromResponse(response, data);
  }

  return data as T;
}

/**
 * API Client namespace
 */
export const api = {
  /**
   * Scan endpoints
   */
  scan: {
    /** Only check the named site session on an explicit user action. */
    async status(sessionId: string): Promise<boolean> {
      const token = getSessionToken(sessionId);
      if (!token) throw new APIError('Missing session proof', 'SESSION_TOKEN_MISSING', 401);
      const result = await apiRequest<{ exists: boolean; consentGiven?: number }>(
        `/v1/scan/status/${encodeURIComponent(sessionId)}`,
        { headers: { 'X-Session-Token': token }, cache: 'no-store' },
      );
      if (result?.exists === false) return false;
      if (result?.exists !== true || result.consentGiven !== 1) {
        throw new APIError('Session status unconfirmed', 'INVALID_RESPONSE', 200);
      }
      return true;
    },

    /**
     * Submit a fingerprint scan
     */
    async submit(
      fingerprint: FingerprintPayload,
      options?: {
        storeData?: boolean;
        consent?: boolean;
        turnstileToken?: string;
        core?: CoreSignals | null;
        onSessionReady?: (sessionId: string) => void;
      },
    ): Promise<{
      success: boolean;
      stored?: boolean;
      sessionId: string;
      report: ValuationReport;
      comparison: ComparisonStats;
      network: NetworkIntelligence | null;
    }> {
      // Default to the site-wide consent banner state: only 'granted' opts in
      // to server-side storage; 'denied'/'unset' stay local-only.
      const consent = options?.consent ?? getConsent() === 'granted';

      // Start session
      const start = await apiRequest<ScanStartResponse>('/v1/scan/start', {
        method: 'POST',
        body: JSON.stringify({
          consent,
          turnstileToken: options?.turnstileToken,
        }),
      });

      if (consent) {
        if (start?.success !== true || typeof start.sessionId !== 'string' || !start.sessionId.trim() ||
            typeof start.sessionToken !== 'string' || !start.sessionToken.trim()) {
          throw new APIError('No usable session proof', 'SESSION_TOKEN_MISSING', 401);
        }
        // Pair the pending case and its ownership proof before any upload.
        options?.onSessionReady?.(start.sessionId);
        storeSessionToken(start.sessionId, start.sessionToken);
      }

      // Collect fingerprint
      const collect = await apiRequest<{
        success: boolean;
        stored?: boolean;
        report: ValuationReport;
        hashes?: { full: string; hardware: string; software: string };
      }>('/v1/scan/collect', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: start.sessionId,
          fingerprint,
          consent,
          ...(consent && options?.core ? { core_signals: options.core } : {}),
        }),
      });

      // Optional population comparison
      let comparison: ComparisonStats = {
        uniqueness: 0,
        percentile: 0,
        similarCount: 0,
        totalScans: 0,
        componentComparisons: {},
      };

      if (collect.success === true && collect.stored === true && collect.hashes?.full) {
        try {
          const stats = await apiRequest<{
            found: boolean;
            rarity?: {
              score: number;
              percentile: number;
              similarFingerprints: number;
            };
            total?: number;
          }>(`/v1/stats/compare/${collect.hashes.full}`);

          if (stats.found && stats.rarity) {
            comparison = {
              uniqueness: stats.rarity.score,
              percentile: stats.rarity.percentile,
              similarCount: stats.rarity.similarFingerprints,
              totalScans: stats.total ?? 0,
              componentComparisons: {},
            };
          }
        } catch (err) {
          console.warn('[api] stats comparison failed', err);
        }
      }

      return {
        success: collect.success,
        stored: collect.stored,
        sessionId: start.sessionId,
        report: collect.report,
        comparison,
        network: start.network ?? null,
      };
    },
  },

  /**
   * RTB simulation endpoints
   */
  rtb: {
    /**
     * Run an RTB auction simulation.
     *
     * The declared type is the shared contract; callers still normalize the
     * payload through `lib/rtb-mapping` because the deployed API can be older
     * than the contract.
     */
    async simulate(
      fingerprint: FingerprintPayload,
    ): Promise<RTBSimulateResponse> {
      return apiRequest('/v1/rtb/simulate', {
        method: 'POST',
        body: JSON.stringify({ fingerprint }),
      });
    },
  },

  /**
   * Defense testing endpoints
   */
  defense: {
    /**
     * Run DNS leak test
     */
    async dnsLeakTest(): Promise<{
      status: 'passed' | 'failed' | 'inconclusive';
      leaking: boolean;
      resolvers: Array<{
        ip: string;
        hostname?: string;
        isp?: string;
        country?: string;
        isSecure: boolean;
      }>;
      provider: string | null;
      isEncrypted: boolean;
    }> {
      const res = await apiRequest<{
        success: boolean;
        resolver: { ip: string; provider: string; isEncrypted: boolean };
        leakTest: {
          passed: boolean;
          leakedIPs: string[];
          status?: 'passed' | 'failed' | 'inconclusive';
        };
      }>('/v1/defense/dns');

      // Older workers returned `passed: true` even though they could not
      // observe the visitor's device resolver. Treat a missing status as
      // inconclusive during rolling deployment rather than showing a false
      // secure result.
      const status = res.leakTest.status ?? 'inconclusive';

      return {
        status,
        leaking: status === 'failed',
        resolvers:
          status === 'inconclusive'
            ? []
            : [
                {
                  ip: res.resolver.ip,
                  hostname: undefined,
                  isp: res.resolver.provider,
                  country: undefined,
                  isSecure: status === 'passed' && res.resolver.isEncrypted,
                },
              ],
        provider: status === 'inconclusive' ? null : res.resolver.provider,
        isEncrypted: status === 'passed' && res.resolver.isEncrypted,
      };
    },
  },

  /**
   * Statistics endpoints
   */
  stats: {
    /**
     * Get global fingerprint statistics
     */
    async getGlobal(): Promise<{
      totalScans: number;
      uniqueFingerprints: number;
      averageEntropy: number;
      componentStats: Record<
        string,
        {
          uniqueValues: number;
          averageBits: number;
          topValues: Array<{
            value: string;
            count: number;
            percentage: number;
          }>;
        }
      >;
    }> {
      const res = await apiRequest<{
        totalScans: number;
        uniqueFingerprints: number;
        averageEntropy: number;
        entropyDistribution: Record<string, number>;
      }>('/v1/stats/global');

      return {
        totalScans: res.totalScans,
        uniqueFingerprints: res.uniqueFingerprints,
        averageEntropy: res.averageEntropy,
        componentStats: {},
      };
    },
  },

  /**
   * AI chat endpoints
   */
  ai: {
    /**
     * Multi-turn chat with the analysis assistant. The worker prepends its own
     * system prompt; we only ever send user/assistant turns.
     */
    async chat(
      messages: AIChatMessage[],
      fingerprintContext?: AIChatContext,
    ): Promise<AIChatResponse> {
      // The worker caps history at 20 turns. The browser never sends a system
      // turn; policy remains owned by the worker.
      const recentMessages = messages.slice(-20);

      try {
        return await apiRequest<AIChatResponse>('/v1/ai/chat', {
          method: 'POST',
          body: JSON.stringify({
            messages: recentMessages,
            fingerprintContext,
          }),
        });
      } catch (error) {
        // During a rolling deployment, the previous worker only understands
        // `{ prompt }`. Retry validation failures once with the last user turn;
        // network/authorization/rate-limit errors must keep their real status.
        const legacyCompatible =
          error instanceof APIError &&
          (error.status === 400 || error.status === 422);
        const latestUserMessage = [...recentMessages]
          .reverse()
          .find((message) => message.role === 'user');

        if (!legacyCompatible || !latestUserMessage) throw error;

        return apiRequest<AIChatResponse>('/v1/ai/chat', {
          method: 'POST',
          body: JSON.stringify({
            prompt: latestUserMessage.content,
            fingerprintContext,
          }),
        });
      }
    },
  },

  /**
   * Privacy endpoints
   */
  privacy: {
    /**
     * Export all data associated with a session (GDPR compliance)
     */
    async exportData(sessionId: string): Promise<{
      success: boolean;
      exportUrl: string;
      expiresAt: string;
    }> {
      return apiRequest(`/v1/privacy/export/${sessionId}`, {
        method: 'POST',
        headers: sessionHeaders(sessionId),
      });
    },

    /**
     * Delete the current opted-in session after proving ownership with the
     * token minted by /v1/scan/start. This intentionally does not create a
     * fingerprint-wide permanent opt-out.
     */
    async deleteSession(sessionId: string): Promise<{
      success: boolean;
      deletedCount: { sessions: number; fingerprints: number };
      permanentOptOut: boolean;
      analysisDeletionConfirmed: boolean;
      message: string;
    }> {
      const token = getSessionToken(sessionId);
      if (!token) {
        throw new APIError(
          'The ownership token for this session is not available on this device.',
          'SESSION_TOKEN_MISSING',
          401,
        );
      }

      const receipt = await apiRequest<OptOutResponse & { permanentOptOut: boolean }>('/v1/privacy/opt-out', {
        method: 'POST',
        headers: { 'X-Session-Token': token },
        body: JSON.stringify({
          sessions: [{ id: sessionId, token }],
          reason: 'Deleted from the case summary',
        }),
      });
      if (receipt?.success !== true || receipt.deletedCount?.sessions !== 1 ||
          receipt.permanentOptOut !== false || typeof receipt.analysisDeletionConfirmed !== 'boolean') {
        throw new APIError('Removal was not confirmed', 'INVALID_RESPONSE', 200);
      }
      return {
        ...receipt,
        deletedCount: receipt.deletedCount,
        analysisDeletionConfirmed: receipt.analysisDeletionConfirmed,
      };
    },
  },
};
