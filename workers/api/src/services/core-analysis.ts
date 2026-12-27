/**
 * Client for the analysis service. Only opted-in scans are sent to it.
 * It runs after the visitor's response has been built, so it can neither change nor delay it.
 */

import type { Env } from '../types';
import { handleAnalyze } from '../vendor/worker.mjs';

const MAX_CORE_SIGNALS_BYTES = 32 * 1024;
/**
 * Runs in the background, so it can wait. Giving up early risks a stored copy whose
 * reference never reaches us, which a deletion request could then not find.
 */
const ANALYZE_TIMEOUT_MS = 10_000;
const DELETE_BATCH_SIZE = 100;
const DELETE_TIMEOUT_MS = 10_000;
const CORE_REF_PATTERN = /^bronze\.h1:[0-9a-f]{64}$/;

export interface CoreSignals {
  schema: string;
  signals: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Take only `schema` and `signals` from the untrusted body; anything else is ignored. */
export function readCoreSignals(rawBody: unknown): CoreSignals | null {
  const core = isPlainObject(rawBody) ? rawBody.core_signals : undefined;
  if (!isPlainObject(core)) return null;
  const { schema, signals } = core;
  if (schema !== 'signals.v1' || !isPlainObject(signals)) return null;
  if (new TextEncoder().encode(JSON.stringify(core)).byteLength > MAX_CORE_SIGNALS_BYTES) {
    return null;
  }
  return { schema, signals };
}

/** Delete stored observations by reference. Throws unless every batch succeeded. */
async function deleteCoreObservations(env: Env, refs: string[]): Promise<void> {
  if (refs.length === 0) return;
  if (!env.PRIVATE_ORIGIN || !env.CONSUMER_KEY) {
    throw new Error('Analysis service is not configured');
  }
  const url = `${env.PRIVATE_ORIGIN.replace(/\/+$/, '')}/v1/observations/delete`;
  for (let i = 0; i < refs.length; i += DELETE_BATCH_SIZE) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': env.CONSUMER_KEY },
      body: JSON.stringify({ refs: refs.slice(i, i + DELETE_BATCH_SIZE) }),
      signal: AbortSignal.timeout(DELETE_TIMEOUT_MS),
    }).catch(() => null);
    if (response?.status !== 200) {
      throw new Error(`Analysis service deletion failed (${response?.status ?? 'unreachable'})`);
    }
    const receipt: unknown = await response.json().catch(() => null);
    // A repeated removal may legitimately acknowledge zero remaining matches.
    if (!isPlainObject(receipt) || receipt.api_version !== 'v1' ||
        typeof receipt.request_id !== 'string' || !receipt.request_id.trim() ||
        typeof receipt.deleted !== 'number' || !Number.isSafeInteger(receipt.deleted) ||
        receipt.deleted < 0) {
      throw new Error('Analysis service removal was not confirmed');
    }
  }
}

/**
 * Both withdrawal routes verify ownership before entering here. Keep references
 * until the service has acknowledged removal and the site deletion is proven.
 */
export async function withdrawSessions(env: Env, sessionIds: string[]) {
  const targets: Array<{ sessionId: string; ref: string | null }> = [];
  for (const sessionId of new Set(sessionIds)) {
    const row = await env.DB.prepare('SELECT ref FROM core_refs WHERE session_id = ?')
      .bind(sessionId)
      .first<{ ref: string }>();
    if (row && !CORE_REF_PATTERN.test(row.ref)) throw new Error('Invalid removal reference');
    targets.push({ sessionId, ref: row?.ref ?? null });
  }
  const refs = targets.flatMap(({ ref }) => ref ? [ref] : []);
  await deleteCoreObservations(env, refs);

  // Compare the entire set in the DELETE itself. A late reference or a missing
  // session blocks the whole request. RETURNING excludes cascading child rows.
  const deleted = await env.DB.prepare(`
    WITH targets(id, expected) AS (VALUES ${targets.map(() => '(?, ?)').join(', ')})
    DELETE FROM sessions WHERE id IN (SELECT id FROM targets)
      AND (SELECT COUNT(*) FROM targets t
           JOIN sessions s ON s.id = t.id
           LEFT JOIN core_refs r ON r.session_id = t.id
           WHERE r.ref IS t.expected) = ?
    RETURNING id
  `).bind(...targets.flatMap(({ sessionId, ref }) => [sessionId, ref]), targets.length)
    .all<{ id: string }>();
  if (!deleted.success || !deleted.meta.changes || deleted.results.length !== targets.length) {
    return null;
  }
  for (const { sessionId, ref } of targets) {
    if (ref) await forgetRef(env.DB, sessionId, ref);
  }
  return { sessions: deleted.results.length, analysisDeletionConfirmed: refs.length === targets.length };
}

async function forgetRef(db: D1Database, sessionId: string, ref: string) {
  await db.prepare('DELETE FROM core_refs WHERE session_id = ? AND ref = ?')
    .bind(sessionId, ref).run();
}

/** Remember which stored observation belongs to a session, unless that session is already gone. */
async function saveCoreRef(db: D1Database, sessionId: string, ref: string): Promise<boolean> {
  try {
    const result = await db
      .prepare(
        `INSERT OR REPLACE INTO core_refs (session_id, ref)
         SELECT ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?)`
      )
      .bind(sessionId, ref, sessionId)
      .run();
    return result.success && result.meta?.changes === 1;
  } catch {
    return false;
  }
}

/** Call only for a scan whose visitor agreed to server storage. */
export async function runCoreAnalysis(input: {
  env: Env;
  request: Request;
  sessionId: string;
  core: CoreSignals;
}): Promise<void> {
  const { env, request, sessionId, core } = input;
  try {
    const response = await handleAnalyze(
      {
        headers: request.headers,
        cf: (request as Request & { cf?: unknown }).cf,
        body: new Response(JSON.stringify(core)).body,
      },
      env,
      { timeoutMs: ANALYZE_TIMEOUT_MS }
    );
    const result = (await response.json()) as {
      core_status?: string;
      stored?: boolean;
      hashes?: { bronze?: string } | null;
    };
    console.log(
      `[core-analysis] status=${result.core_status ?? `http_${response.status}`} stored=${result.stored === true}`
    );

    const ref = result.hashes?.bronze;
    if (result.stored !== true || !ref || !CORE_REF_PATTERN.test(ref)) return;
    if (!(await saveCoreRef(env.DB, sessionId, ref))) {
      // A late response can outlive its session. Preserve the real reference
      // for recovery if the compensating removal is not acknowledged.
      try {
        await deleteCoreObservations(env, [ref]);
      } catch (error) {
        await env.DB.prepare('INSERT OR IGNORE INTO core_refs (session_id, ref) VALUES (?, ?)')
          .bind(sessionId, ref).run();
        throw error;
      }
      console.warn('[core-analysis] reference not saved; stored copy deleted');
    }
  } catch (err) {
    console.error('[core-analysis] failed:', err instanceof Error ? err.message : 'Unknown error');
  }
}
