export function handleAnalyze(
  request: {
    headers: Headers;
    cf?: unknown;
    body: ReadableStream<Uint8Array> | null;
  },
  env: { PRIVATE_ORIGIN?: string; CONSUMER_KEY?: string; STORE_OBSERVATIONS?: string },
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number; fallbackClientIP?: string }
): Promise<Response>;
