/**
 * Second signal set for the analysis service, sent with an opted-in scan only.
 * Optional by design: any failure, delay or oversize sends the scan without it.
 */

/** Extra wait after the main collector finishes. */
const CORE_GRACE_MS = 1500;
/** The API ignores larger signal sets. */
const MAX_CORE_BYTES = 32 * 1024;

export interface CoreSignals {
  schema: string;
  signals: object;
}

/** Never rejects. */
export async function collectCoreSignals(): Promise<CoreSignals | null> {
  try {
    const { collectSignals } = await import('@/vendor/browser-signals/index.js');
    const { schema, signals } = await collectSignals({ probeWebRTC: false });
    return { schema, signals };
  } catch {
    return null;
  }
}

export async function settleCoreSignals(
  pending: Promise<CoreSignals | null>
): Promise<CoreSignals | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const core = await Promise.race([
    pending,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CORE_GRACE_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!core) return null;
  return new TextEncoder().encode(JSON.stringify(core)).byteLength <= MAX_CORE_BYTES ? core : null;
}
