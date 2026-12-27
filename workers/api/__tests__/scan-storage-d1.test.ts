import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../src';
import { storedTier } from '../src/routes/scan';
import { mintSessionToken } from '../src/services/session-token';
import { createMockEnv } from './helpers/mock-env';

// Exercise the repository SQL with the D1 runtime bundled with the pinned Wrangler.
const { Miniflare } = createRequire(createRequire(import.meta.url).resolve('wrangler'))('miniflare');
const runtime = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['DB'] });
let db: D1Database;
const ref = `bronze.h1:${'a'.repeat(64)}`;
const ack = { api_version: 'v1', request_id: 'test', deleted: 1 };

beforeAll(async () => {
  db = await runtime.getD1Database('DB');
  for (const file of ['schema.sql', 'migrations/002_complete_schema.sql',
    'migrations/003_optout_by_fingerprint.sql', 'migrations/004_core_refs.sql']) {
    const sql = readFileSync(new URL('../src/db/' + file, import.meta.url), 'utf8');
    for (const statement of sql.replace(/--.*$/gm, '').split(';')) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }
}, 30000);
afterEach(() => vi.unstubAllGlobals());
afterAll(() => runtime.dispose());

async function session(id: string) {
  await db.prepare(`INSERT INTO sessions
    (id, fingerprint_hash, hardware_hash, software_hash, entropy_bits, ip_hash, consent_given)
    VALUES (?, 'test', 'test', 'test', 1, 'test', 1)`).bind(id).run();
}

async function link(id: string) {
  await db.prepare('INSERT INTO core_refs (session_id, ref) VALUES (?, ?)').bind(id, ref).run();
}

it('writes all five engine tiers under the original CHECK constraint', async () => {
  await session('bands');
  const insert = db.prepare(`INSERT INTO fingerprint_analyses
    (id, session_id, fingerprint_hash, total_entropy, tier) VALUES (?, 'bands', 'test', 1, ?)`);
  await expect(insert.bind('old', 'low').run()).rejects.toThrow(/CHECK constraint/);
  for (const [tier, value] of Object.entries(storedTier)) await insert.bind(tier, value).run();
  const { results } = await db.prepare('SELECT id, tier FROM fingerprint_analyses WHERE session_id = ?')
    .bind('bands').all<{ id: string; tier: string }>();
  expect(Object.fromEntries(results.map(row => [row.id, row.tier]))).toEqual({
    low: 'common', medium: 'uncommon', high: 'rare', very_high: 'very_rare', unique: 'unique',
  });
});

it('stores a non-unique scan once, then honors a permanent opt-out for the same input', async () => {
  const { env } = createMockEnv({ DB: db });
  const background: Promise<unknown>[] = [];
  const collect = (id: string) => app.request('/v1/scan/collect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: id, consent: true, core_signals: { schema: 'signals.v1', signals: {} },
      fingerprint: {
        hardware: { screen: { width: 1920, height: 1080, pixelRatio: 1, colorDepth: 24 }, cpu: 4, memory: null },
        software: { userAgent: 'test', platform: 'Win32', language: 'en-US', languages: ['en-US'],
          plugins: [], timezone: 'UTC', timezoneOffset: 0 },
        capabilities: {}, network: {}, meta: { sessionId: 'input', timestamp: 0, sdkVersion: '1' },
      },
    }),
  }, env, { waitUntil: p => background.push(p) } as ExecutionContext);
  const first = await collect('allowed');
  const body = await first.json() as { stored: boolean; report: { entropy: { tier: string } }; hashes: { full: string } };
  expect(first.status).toBe(200);
  expect(body.stored).toBe(true);
  expect(body.report.entropy.tier).not.toBe('unique');
  expect(background).toHaveLength(1);
  await Promise.all(background);
  const token = await mintSessionToken('allowed', env.SESSION_TOKEN_SECRET!);
  const withdrawal = await app.request('/v1/privacy/opt-out', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessions: [{ id: 'allowed', token }], fingerprintHash: body.hashes.full }),
  }, env);
  await expect(withdrawal.json()).resolves.toMatchObject({ success: true, permanentOptOut: true });
  await expect((await collect('excluded')).json()).resolves.toMatchObject({ success: true, stored: false });
  expect(background).toHaveLength(1);
  expect(await db.prepare("SELECT id FROM sessions WHERE id IN ('allowed','excluded')").first()).toBeNull();
});

describe.each(['consent', 'opt-out'])('withdrawal via %s', route => {
  async function withdraw(id: string, database = db) {
    const { env } = createMockEnv({ DB: database, PRIVATE_ORIGIN: 'https://analysis.example', CONSUMER_KEY: 'test' });
    const token = await mintSessionToken(id, env.SESSION_TOKEN_SECRET!);
    return app.request('/v1/privacy/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(route === 'consent' ? { sessionId: id, token, consent: false } : { sessions: [{ id, token }] }),
    }, env);
  }

  it('does not acknowledge a zero-row delete', async () => {
    const response = await withdraw('missing');
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ success: false });
  });

  it('retains the session and a late reference until a confirmed retry', async () => {
    const id = route + '-late';
    await session(id);
    // Interleave the background write immediately after the real empty lookup.
    const interleaved = {
      prepare(sql: string) {
        const statement = db.prepare(sql);
        if (!sql.startsWith('SELECT ref FROM core_refs')) return statement;
        return { bind: (key: string) => ({ first: async () => {
          const previous = await statement.bind(key).first();
          await link(key);
          return previous;
        } }) };
      },
    } as D1Database;
    expect((await withdraw(id, interleaved)).status).toBe(409);
    const joined = db.prepare('SELECT 1 FROM sessions JOIN core_refs ON session_id = id WHERE id = ?').bind(id);
    expect(await joined.first()).toBeTruthy();
    vi.stubGlobal('fetch', async () => Response.json(ack));
    await expect((await withdraw(id)).json()).resolves.toMatchObject({ success: true, analysisDeletionConfirmed: true });
    expect(await db.prepare('SELECT id FROM sessions WHERE id = ?').bind(id).first()).toBeNull();
    expect(await db.prepare('SELECT ref FROM core_refs WHERE session_id = ?').bind(id).first()).toBeNull();
  });

  it('keeps both records after delayed, malformed or lost removal replies', async () => {
    const id = route + '-uncertain';
    await session(id);
    await link(id);
    for (const reply of [
      () => Response.json(ack, { status: 202 }),
      () => new Response(null, { status: 204 }),
      () => new Response('invalid'),
      () => Response.json({ ...ack, deleted: -1 }),
      () => Response.json({ deleted: 1 }),
      () => Promise.reject(new Error('lost')),
    ]) {
      vi.stubGlobal('fetch', async () => reply());
      expect((await withdraw(id)).status).toBeGreaterThanOrEqual(500);
      expect(await db.prepare('SELECT 1 FROM sessions JOIN core_refs ON session_id = id WHERE id = ?')
        .bind(id).first()).toBeTruthy();
    }
  });
});
