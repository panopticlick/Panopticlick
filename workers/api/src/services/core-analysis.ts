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
  if (typeof schema !== 'string' || !isPlainObject(signals)) return null;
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
    if (!response?.ok) {
      throw new Error(`Analysis service deletion failed (${response?.status ?? 'unreachable'})`);
    }
  }
}

/**
 * Delete the analysis service copies of these sessions, then forget their references.
 * Call it before deleting the sessions, and keep them if it throws.
 */
export async function deleteSessionCoreCopies(env: Env, sessionIds: string[]): Promise<void> {
  const found: Array<{ sessionId: string; ref: string }> = [];
  for (const sessionId of sessionIds) {
    const row = await env.DB.prepare('SELECT ref FROM core_refs WHERE session_id = ?')
      .bind(sessionId)
      .first<{ ref: string }>();
    if (row?.ref) found.push({ sessionId, ref: row.ref });
  }
  await deleteCoreObservations(env, found.map((row) => row.ref));
  for (const { sessionId } of found) {
    await env.DB.prepare('DELETE FROM core_refs WHERE session_id = ?').bind(sessionId).run();
  }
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
    return result.success && result.meta?.changes !== 0;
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
      await deleteCoreObservations(env, [ref]);
      console.warn('[core-analysis] reference not saved; stored copy deleted');
    }
  } catch (err) {
    console.error('[core-analysis] failed:', err instanceof Error ? err.message : 'Unknown error');
  }
}
