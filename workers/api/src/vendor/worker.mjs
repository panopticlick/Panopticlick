/**
 * Zero-dependency Cloudflare Worker edge adapter for the browser-signal API (~150 LOC).
 * - Enforces 64 KiB streaming JSON body cap (boundedJson).
 * - Extracts CF-Connecting-IP, 15-header normalized allowlist, and request.cf TLS/geo metadata.
 * - Compares any transient webrtc_candidates against CF-Connecting-IP inside the Worker and strips raw IPs.
 * - Calls PRIVATE_ORIGIN/v1/analyze with X-API-Key and 2.5s AbortSignal.timeout.
 * - Degrades honestly on timeout/5xx without ever leaking PRIVATE_ORIGIN or CONSUMER_KEY.
 */

const MAX_BODY_BYTES = 65536;
const DEFAULT_TIMEOUT_MS = 2500;

const ALLOWED_HEADERS = [
  ["user-agent", "user_agent"],
  ["accept", "accept"],
  ["accept-language", "accept_language"],
  ["accept-encoding", "accept_encoding"],
  ["sec-ch-ua", "sec_ch_ua"],
  ["sec-ch-ua-mobile", "sec_ch_ua_mobile"],
  ["sec-ch-ua-platform", "sec_ch_ua_platform"],
  ["sec-ch-ua-platform-version", "sec_ch_ua_platform_version"],
  ["sec-ch-ua-arch", "sec_ch_ua_arch"],
  ["sec-ch-ua-bitness", "sec_ch_ua_bitness"],
  ["sec-ch-ua-model", "sec_ch_ua_model"],
  ["sec-ch-ua-full-version-list", "sec_ch_ua_full_version_list"],
  ["sec-fetch-site", "sec_fetch_site"],
  ["sec-fetch-mode", "sec_fetch_mode"],
  ["sec-fetch-dest", "sec_fetch_dest"],
];

const PRIVATE_V4 = [
  /^0\./, /^10\./, /^127\./, /^169\.254\./, /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

const RESPONSE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

export async function boundedJson(request, limit = MAX_BODY_BYTES) {
  const cl = Number(request.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > limit) throw Object.assign(new Error("payload_too_large"), { status: 413 });
  if (!request.body) throw Object.assign(new Error("empty_body"), { status: 400 });
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw Object.assign(new Error("payload_too_large"), { status: 413 });
      text += decoder.decode(value, { stream: true });
    }
    const parsed = JSON.parse(text + decoder.decode());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw Object.assign(new Error("invalid_json"), { status: 400 });
    }
    return parsed;
  } catch (err) {
    if (err?.status) throw err;
    throw Object.assign(new Error("invalid_json"), { status: 400 });
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function normalizeIP(raw) {
  let s = String(raw || "").trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  if (s.startsWith("::ffff:") && s.includes(".")) s = s.slice(7);
  return s;
}

function isPublicIP(ip) {
  if (!ip || ip.endsWith(".local")) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return !PRIVATE_V4.some((re) => re.test(ip));
  if (ip.includes(":")) return !(ip === "::" || ip === "::1" || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip));
  return false;
}

function analyzeWebRTC(candidates, clientIP) {
  const exit = normalizeIP(clientIP);
  let hasPublic = false;
  let matchesExit = null;
  let hasIPv6 = false;
  let mdnsCount = 0;
  for (const raw of candidates) {
    const addr = normalizeIP(raw);
    if (!addr) continue;
    if (addr.endsWith(".local")) { mdnsCount++; continue; }
    if (addr.includes(":")) hasIPv6 = true;
    if (isPublicIP(addr)) {
      hasPublic = true;
      if (addr === exit) matchesExit = matchesExit === false ? false : true;
      else matchesExit = false;
    }
  }
  return {
    webrtc_probed: true,
    webrtc_disabled: false,
    webrtc_has_public_ip: hasPublic,
    webrtc_matches_client_ip: hasPublic ? Boolean(matchesExit) : null,
    webrtc_has_ipv6: hasIPv6,
    webrtc_mdns_only: candidates.length > 0 && mdnsCount === candidates.length,
  };
}

function extractEdge(request) {
  const headers = {};
  const presence = [];
  for (const [hdrName, field] of ALLOWED_HEADERS) {
    const val = request.headers.get(hdrName);
    if (val !== null) {
      headers[field] = val.slice(0, 1024);
      presence.push(hdrName);
    } else {
      headers[field] = null;
    }
  }
  const cf = request.cf && typeof request.cf === "object" ? request.cf : {};
  const str = (v, max = 128) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const num = (v) => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return {
    http_protocol: str(cf.httpProtocol, 32),
    tls_version: str(cf.tlsVersion, 32),
    tls_cipher: str(cf.tlsCipher, 128),
    tls_client_hello_length: num(cf.tlsClientHelloLength),
    tls_client_ciphers_sha1: str(cf.tlsClientCiphersSha1, 128),
    tls_client_extensions_sha1: str(cf.tlsClientExtensionsSha1, 128),
    tls_client_key_exchange_group: str(cf.tlsClientKeyExchangeGroup, 64),
    request_priority: str(cf.requestPriority, 128),
    client_tcp_rtt_ms: num(cf.clientTcpRtt),
    cf_country: str(cf.country, 8),
    cf_timezone: str(cf.timezone, 128),
    cf_asn: num(cf.asn),
    ja4: str(cf.botManagement?.ja4, 64),
    headers,
    header_presence: presence,
  };
}

function degradedResponse(clientPayload) {
  return new Response(
    JSON.stringify({
      api_version: "v1",
      core_status: "degraded",
      verdict: "unverified",
      trust_score: null,
      visitor_id: null,
      hashes: null,
      findings: [],
      ip: { status: "not_measured" },
      stored: false,
      admitted_to_stats: false,
      client_signals_received: Boolean(clientPayload?.signals),
    }),
    { status: 200, headers: RESPONSE_HEADERS }
  );
}

export async function handleAnalyze(request, env, options = {}) {
  const send = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let body;
  try {
    body = await boundedJson(request, MAX_BODY_BYTES);
  } catch (err) {
    const status = err?.status || 400;
    return new Response(
      JSON.stringify({ error: { code: status === 413 ? "payload_too_large" : "invalid_request", message: err.message } }),
      { status, headers: RESPONSE_HEADERS }
    );
  }

  const clientIP = request.headers.get("CF-Connecting-IP") || options.fallbackClientIP || "";
  if (!clientIP || !env?.PRIVATE_ORIGIN || !env?.CONSUMER_KEY) {
    return degradedResponse(body);
  }

  const signals = body.signals && typeof body.signals === "object" ? { ...body.signals } : {};
  if (Array.isArray(body.webrtc_candidates)) {
    signals.network_leaks = {
      ...(signals.network_leaks && typeof signals.network_leaks === "object" ? signals.network_leaks : {}),
      ...analyzeWebRTC(body.webrtc_candidates, clientIP),
    };
  }

  const upstreamPayload = {
    schema: body.schema || "signals.v1",
    store: Boolean(env.STORE_OBSERVATIONS === "true" || env.STORE_OBSERVATIONS === true),
    client_ip: clientIP.trim(),
    edge: extractEdge(request),
    signals,
  };

  try {
    const origin = String(env.PRIVATE_ORIGIN).replace(/\/+$/, "");
    const res = await send(`${origin}/v1/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": env.CONSUMER_KEY,
      },
      body: JSON.stringify(upstreamPayload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      if (res.status >= 500) return degradedResponse(body);
      const errText = await res.text();
      return new Response(errText, { status: res.status, headers: RESPONSE_HEADERS });
    }
    const upstreamJson = await res.json();
    return new Response(JSON.stringify({ core_status: "ok", ...upstreamJson }), {
      status: 200,
      headers: RESPONSE_HEADERS,
    });
  } catch {
    // Honest degraded client-only fallback; never throws or leaks PRIVATE_ORIGIN / CONSUMER_KEY.
    return degradedResponse(body);
  }
}

export default {
  fetch(request, env) {
    return handleAnalyze(request, env);
  },
};
