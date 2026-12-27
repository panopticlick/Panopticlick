/**
 * The analysis service only ever sees an opted-in scan, and its copy is deleted
 * before the session that points to it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src';
import { readCoreSignals, runCoreAnalysis, withdrawSessions } from '../src/services/core-analysis';
import { mintSessionToken } from '../src/services/session-token';
import { createMockD1, createMockEnv } from './helpers/mock-env';

const REF = `bronze.h1:${'a'.repeat(64)}`;
const service = { PRIVATE_ORIGIN: 'https://analysis.example', CONSUMER_KEY: 'test-consumer-key', STORE_OBSERVATIONS: 'true' };
const core = { schema: 'signals.v1', signals: { screen: { width: 1 } } };

const request = () =>
  new Request('https://api.panopticlick.org/v1/scan/collect', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': '203.0.113.10' },
  });

function stubService(body: unknown, status = 200) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return Response.json(body, { status });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('analysis service', () => {
  it.each(['', 'signals.v2', ' signals.v1', 1, null])('rejects unsupported schema %j', (schema) => {
    expect(readCoreSignals({ core_signals: { schema, signals: {} } })).toBeNull();
  });

  it('rejects missing, malformed or excessive optional signals', () => {
    expect(readCoreSignals({})).toBeNull();
    for (const signals of [null, [], { x: 'x'.repeat(32 * 1024) }]) {
      expect(readCoreSignals({ core_signals: { ...core, signals } })).toBeNull();
    }
  });

  it('keeps the reference of a stored scan', async () => {
    const calls = stubService({ stored: true, hashes: { bronze: REF } });
    const db = createMockD1([[/INSERT OR REPLACE INTO core_refs/, { changes: 1 }]]);
    const { env } = createMockEnv({ db, ...service });

    await runCoreAnalysis({ env, request: request(), sessionId: 'ses_1', core });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.store).toBe(true);
    expect(calls[0]!.body.client_ip).toBe('203.0.113.10');
    expect(db.calls.find((c) => c.sql.includes('core_refs'))!.params).toEqual(['ses_1', REF, 'ses_1']);
  });

  it('deletes the stored copy when the session is already gone', async () => {
    const calls = stubService({ stored: true, hashes: { bronze: REF }, api_version: 'v1', request_id: 'test', deleted: 1 });
    const db = createMockD1([[/INSERT OR REPLACE INTO core_refs/, { changes: 0 }]]);
    const { env } = createMockEnv({ db, ...service });

    await runCoreAnalysis({ env, request: request(), sessionId: 'ses_1', core });

    expect(calls.map((c) => c.url)).toEqual([
      'https://analysis.example/v1/analyze',
      'https://analysis.example/v1/observations/delete',
    ]);
    expect(calls[1]!.body).toEqual({ refs: [REF] });
    expect(db.sqlLog().some((sql) => sql.includes('INSERT OR IGNORE'))).toBe(false);
  });

  it('preserves recovery evidence if a late reply cannot be compensated', async () => {
    stubService({ stored: true, hashes: { bronze: REF } });
    const { db, env } = createMockEnv(service);
    await runCoreAnalysis({ env, request: request(), sessionId: 'late', core });
    expect(db.calls.at(-1)?.sql).toContain('INSERT OR IGNORE INTO core_refs');
    expect(db.calls.at(-1)?.params).toEqual(['late', REF]);
  });

  it('sends nothing without its secrets', async () => {
    const calls = stubService({});
    const { env } = createMockEnv({ STORE_OBSERVATIONS: 'true' });

    await runCoreAnalysis({ env, request: request(), sessionId: 'ses_1', core });

    expect(calls).toHaveLength(0);
  });

  it('keeps the reference when the service cannot delete', async () => {
    stubService({}, 503);
    const db = createMockD1([[/SELECT ref FROM core_refs/, { first: { ref: REF } }]]);
    const { env } = createMockEnv({ db, ...service });

    await expect(withdrawSessions(env, ['ses_1'])).rejects.toThrow('deletion failed');
    expect(db.sqlLog().some((sql) => sql.startsWith('DELETE'))).toBe(false);
  });

  it('keeps the session when an opt-out cannot reach the service copy', async () => {
    stubService({}, 503);
    const db = createMockD1([[/SELECT ref FROM core_refs/, { first: { ref: REF } }]]);
    const { env } = createMockEnv({ db, ...service });
    const token = await mintSessionToken('ses_1', env.SESSION_TOKEN_SECRET!);

    const response = await app.request(
      '/v1/privacy/opt-out',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://panopticlick.org' },
        body: JSON.stringify({ sessions: [{ id: 'ses_1', token }] }),
      },
      env
    );

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(db.sqlLog().some((sql) => sql.startsWith('DELETE'))).toBe(false);
  });

  it('calls the service from /scan/collect only with consent', async () => {
    const calls = stubService({ stored: false });
    for (const consent of [false, true]) {
      const background: Array<Promise<unknown>> = [];
      const db = createMockD1();
      const { env } = createMockEnv({ db, ...service });
      const response = await app.request(
        '/v1/scan/collect',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://panopticlick.org',
            'CF-Connecting-IP': '203.0.113.10',
          },
          body: JSON.stringify({
            sessionId: 'ses_1',
            consent,
            core_signals: { ...core, store: true, client_ip: '198.51.100.1' },
            fingerprint: {
              hardware: { screen: { width: 1, height: 1, pixelRatio: 1, colorDepth: 24 } },
              software: { userAgent: 'u', platform: 'x', language: 'en', languages: ['en'], plugins: [], timezone: 'UTC', timezoneOffset: 0 },
              capabilities: {},
              network: {},
              meta: { sessionId: 'ses_1', timestamp: 0, sdkVersion: '1' },
            },
          }),
        },
        env,
        { waitUntil: (p: Promise<unknown>) => background.push(p), passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
      );
      await Promise.all(background);
      expect(response.status).toBe(200);
      const sent = calls.filter((c) => c.url.endsWith('/v1/analyze'));
      expect(sent).toHaveLength(consent ? 1 : 0);
      if (consent) {
        expect(sent[0]!.body.client_ip).toBe('203.0.113.10');
        expect(sent[0]!.body.signals).toEqual(core.signals);
      }
    }
  });
});
