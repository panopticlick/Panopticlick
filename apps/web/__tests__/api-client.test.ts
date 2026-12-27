import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APIError,
  api,
  clearSessionToken,
  getSessionToken,
  storeSessionToken,
} from '../src/lib/api-client';

afterEach(() => {
  clearSessionToken();
  vi.unstubAllGlobals();
});

describe('APIError', () => {
  it('normalizes the Worker nested error envelope and Retry-After header', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'RATE_LIMITED',
          message: 'AI request limit exceeded',
        },
      }),
      {
        status: 429,
        statusText: 'Too Many Requests',
        headers: {
          'content-type': 'application/json',
          'retry-after': '60',
        },
      },
    );

    const error = APIError.fromResponse(
      response,
      await response.clone().json(),
    );

    expect(error.message).toBe('AI request limit exceeded');
    expect(error.code).toBe('RATE_LIMITED');
    expect(error.status).toBe(429);
    expect(error.retryAfterSeconds).toBe(60);
  });
});

describe('AI rolling-deploy compatibility', () => {
  it('retries a legacy validation response with the last user prompt', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION_ERROR',
              message: 'messages unsupported',
            },
          }),
          {
            status: 422,
            headers: { 'content-type': 'application/json' },
          },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          message: { role: 'assistant', content: 'Legacy worker answer' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const response = await api.ai.chat([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'latest question' },
    ]);

    expect(response.message.content).toBe('Legacy worker answer');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      messages: expect.any(Array),
    });
    expect(
      JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)),
    ).toMatchObject({
      prompt: 'latest question',
    });
  });
});

describe('interrupted scan recovery', () => {
  it('pairs the pending case before collection and never replays a lost request', async () => {
    const onSessionReady = vi.fn();
    const requests = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, sessionId: 'owner', sessionToken: 'proof' }))
      .mockImplementationOnce(async () => {
        expect(onSessionReady).toHaveBeenCalledExactlyOnceWith('owner');
        expect(getSessionToken('owner')).toBe('proof');
        throw new Error('reply lost');
      });
    vi.stubGlobal('fetch', requests);
    await expect(api.scan.submit({} as never, { consent: true, onSessionReady })).rejects.toMatchObject({
      code: 'API_UNAVAILABLE',
    });
    expect(requests).toHaveBeenCalledTimes(2);
    expect(getSessionToken('owner')).toBe('proof');
    expect(getSessionToken('another')).toBeNull();
  });

  it('does not upload a fingerprint without usable recovery proof', async () => {
    const requests = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ success: true, sessionId: 'one', sessionToken: '' }),
    );
    vi.stubGlobal('fetch', requests);
    await expect(api.scan.submit({} as never, { consent: true })).rejects.toMatchObject({
      code: 'SESSION_TOKEN_MISSING',
    });
    expect(requests).toHaveBeenCalledOnce();
  });

  it('checks only the paired session once, without uploading or caching', async () => {
    storeSessionToken('paired', 'proof');
    const requests = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ exists: true, consentGiven: 1 }));
    vi.stubGlobal('fetch', requests);
    await expect(api.scan.status('another')).rejects.toMatchObject({ code: 'SESSION_TOKEN_MISSING' });
    expect(requests).not.toHaveBeenCalled();
    await expect(api.scan.status('paired')).resolves.toBe(true);
    expect(requests).toHaveBeenCalledOnce();
    expect(requests.mock.calls[0]?.[0]).toMatch(/\/v1\/scan\/status\/paired$/);
    expect(requests.mock.calls[0]?.[1]).toMatchObject({
      cache: 'no-store', headers: { 'X-Session-Token': 'proof' },
    });
    expect(requests.mock.calls[0]?.[1]?.body).toBeUndefined();
  });

  it.each([[200, {}], [200, { exists: true }], [202, { exists: true, consentGiven: 1 }]] as const)(
    'rejects ambiguous session status %i %j without discarding access', async (status, data) => {
      storeSessionToken('paired', 'proof');
      vi.stubGlobal('fetch', async () => Response.json(data, { status }));
      await expect(api.scan.status('paired')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
      expect(getSessionToken('paired')).toBe('proof');
    },
  );

  it('does not compare an opted-out result', async () => {
    const requests = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, sessionId: 'owner', sessionToken: 'proof' }))
      .mockResolvedValueOnce(Response.json({ success: true, stored: false, hashes: { full: 'synthetic' }, report: {} }));
    vi.stubGlobal('fetch', requests);
    await expect(api.scan.submit({} as never, { consent: true })).resolves.toMatchObject({ stored: false });
    expect(requests).toHaveBeenCalledTimes(2);
  });
});

describe('privacy ownership requests', () => {
  it('sends the current session id and ownership token for deletion', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        success: true,
        deletedCount: { sessions: 1, fingerprints: 0 },
        permanentOptOut: false,
        analysisDeletionConfirmed: true,
        message: 'deleted',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    storeSessionToken('ses_owned', 'token_owned');

    await api.privacy.deleteSession('ses_owned');

    const options = fetchMock.mock.calls[0]?.[1];
    expect(options?.headers).toMatchObject({
      'X-Session-Token': 'token_owned',
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      sessions: [{ id: 'ses_owned', token: 'token_owned' }],
      reason: 'Deleted from the case summary',
    });
  });

  it.each([
    [200, {}],
    [200, { success: false }],
    [200, { deletedCount: { sessions: 0 } }],
    [200, { analysisDeletionConfirmed: undefined }],
    [202, {}],
  ] as const)('rejects incomplete removal receipts (%i, %j)', async (status, override) => {
    const reply = {
      success: true, permanentOptOut: false, deletedCount: { sessions: 1 },
      analysisDeletionConfirmed: true, ...override,
    };
    vi.stubGlobal('fetch', async () => Response.json(
      status === 200 && !Object.keys(override).length ? {} : reply, { status }
    ));
    storeSessionToken('ses_owned', 'token_owned');
    await expect(api.privacy.deleteSession('ses_owned')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});

describe('DNS result compatibility', () => {
  it('does not trust a legacy worker that omitted an observability status', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        success: true,
        resolver: { ip: 'hidden', provider: 'Cloudflare', isEncrypted: true },
        leakTest: { passed: true, leakedIPs: [] },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.defense.dnsLeakTest()).resolves.toMatchObject({
      status: 'inconclusive',
      leaking: false,
      isEncrypted: false,
      provider: null,
      resolvers: [],
    });
  });
});
