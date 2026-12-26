/**
 * First-party browser signal collector producing signals.v1 payloads.
 *
 * Selected probing techniques adapted with attribution under MIT License:
 * - Audio/canvas/capabilities/fonts probes: Copyright (c) FingerprintJS, Inc. (MIT License)
 * - Prototype/worker integrity checks: Copyright (c) abrahamjuliot (MIT License)
 * - Automation marker checks: Copyright (c) Antoine Vastel, fpscanner (MIT License)
 * - Pure-JS bot markers: Copyright (c) FingerprintJS, Inc., BotD (MIT License)
 *
 * Zero external runtime dependencies; zero outbound network calls; zero cross-site identifiers.
 */
export interface UADataBrand {
    brand: string;
    version: string;
}
export interface CollectorResult {
    schema: "signals.v1";
    signals: {
        collected_at_ms: number;
        duration_ms: number;
        navigator: Record<string, unknown>;
        screen: Record<string, unknown>;
        intl: Record<string, unknown>;
        graphics: Record<string, unknown>;
        audio: Record<string, unknown>;
        fonts: Record<string, unknown>;
        capabilities: Record<string, unknown>;
        integrity: Record<string, unknown>;
        automation: Record<string, unknown>;
        network_leaks: Record<string, unknown>;
        extensions: Record<string, string | number | boolean | null>;
    };
    /** Transient candidate strings consumed and stripped by the same-origin edge Worker. */
    webrtc_candidates?: string[];
}
export interface CollectOptions {
    probeWebRTC?: boolean;
    probeWorker?: boolean;
    probeAudio?: boolean;
    probeWebGPU?: boolean;
    timeoutMs?: number;
}
/**
 * Collects a canonical signals.v1 payload in the browser.
 */
export declare function collectSignals(options?: CollectOptions): Promise<CollectorResult>;
