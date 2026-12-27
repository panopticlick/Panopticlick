'use client';

/**
 * Scan state machine shared by every section of the single-page experience.
 *
 * Owns the whole lifecycle: consent, real collection progress, local valuation,
 * optional server sync, localStorage restore, and the two export paths. UI
 * components read it through `ScanProvider` and never talk to the SDK directly.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FingerprintPayload,
  NetworkIntelligence,
  ValuationReport,
} from '@panopticlick/types';
import { api, clearSessionToken, getSessionToken } from './api-client';
import { collectCoreSignals, settleCoreSignals } from './core-signals';
import {
  consentAllowsStorage,
  getConsent,
  subscribeConsent,
  type ConsentState,
} from './consent';
import { buildDossier, type DossierEntry } from './dossier';

export type ScanPhase = 'idle' | 'scanning' | 'analyzing' | 'complete';

/** Where the currently displayed report came from */
export type ApiStatus = 'idle' | 'pending' | 'synced' | 'local-only' | 'failed';

/** A live scan this session vs. a case file reopened from localStorage */
export type ScanSource = 'live' | 'restored';

export interface EvidenceLine {
  id: number;
  label: string;
  percent: number;
}

export interface ScanController {
  phase: ScanPhase;
  progress: number;
  currentStep: string;
  evidence: EvidenceLine[];
  report: ValuationReport | null;
  dossier: DossierEntry[];
  network: NetworkIntelligence | null;
  sessionId: string | null;
  apiStatus: ApiStatus | 'opted-out';
  error: string | null;
  /** User opted in to server-side storage for this scan */
  storeData: boolean;
  /** Site-wide banner said "no" — server sync is unavailable */
  consentLocked: boolean;
  source: ScanSource | null;
  /** Timestamp of a restored case file, for the "reopened" notice */
  restoredAt: number | null;
  hasResult: boolean;
  exporting: boolean;
  deleting: boolean;
  checking: boolean;
  hasProof: boolean;
  statusChecked: boolean;
  checkServer: () => Promise<void>;
  exportUrl: string | null;
  setStoreData: (value: boolean) => void;
  startScan: () => void;
  reset: () => void;
  downloadReport: () => void;
  exportFromServer: () => void;
  deleteFromServer: () => Promise<boolean>;
}

const STORAGE_KEY = 'panopticlick:lastScan';
const STORAGE_VERSION = 2;

interface StoredScan {
  version: number;
  savedAt: number;
  sessionId: string | null;
  apiStatus: ApiStatus;
  report: ValuationReport;
  dossier: DossierEntry[];
  network: NetworkIntelligence | null;
}

function readStoredScan(): StoredScan | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredScan>;
    if (parsed.version !== STORAGE_VERSION || !parsed.report) return null;
    return {
      version: STORAGE_VERSION,
      savedAt: parsed.savedAt ?? Date.now(),
      sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId.trim() ? parsed.sessionId : null,
      apiStatus: parsed.apiStatus === 'pending' ? 'failed' : parsed.apiStatus ?? 'local-only',
      report: parsed.report,
      dossier: parsed.dossier ?? [],
      network: parsed.network ?? null,
    };
  } catch {
    return null;
  }
}

function writeStoredScan(entry: Omit<StoredScan, 'version' | 'savedAt'>): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...entry, version: STORAGE_VERSION, savedAt: Date.now() })
    );
    return true;
  } catch {
    // Private mode or quota exceeded — the scan still works, it just won't restore
    return false;
  }
}

function clearStoredScan(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clean up
  }
}

// Only update the case that initiated the action. Another tab may already
// have saved a newer one. A status check does not change the scan date.
function recordStorage(sessionId: string, apiStatus: ApiStatus) {
  const saved = readStoredScan();
  if (saved?.sessionId !== sessionId) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...saved, apiStatus, sessionId: apiStatus === 'local-only' ? null : sessionId,
    }));
  } catch {
    // Browser storage may have become unavailable.
  }
}

function triggerDownload(blobUrl: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export function useScan(): ScanController {
  const [phase, setPhase] = useState<ScanPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [currentStep, setCurrentStep] = useState('');
  const [evidence, setEvidence] = useState<EvidenceLine[]>([]);
  const [report, setReport] = useState<ValuationReport | null>(null);
  const [dossier, setDossier] = useState<DossierEntry[]>([]);
  const [network, setNetwork] = useState<NetworkIntelligence | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [apiStatus, setApiStatus] = useState<ScanController['apiStatus']>('idle');
  const [error, setError] = useState<string | null>(null);
  const [storeData, setStoreData] = useState(false);
  const [consentLocked, setConsentLocked] = useState(false);
  const [source, setSource] = useState<ScanSource | null>(null);
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [statusChecked, setStatusChecked] = useState(false);
  const [hasProof, setHasProof] = useState(false);
  const [exportUrl, setExportUrl] = useState<string | null>(null);

  const running = useRef(false);
  const evidenceId = useRef(0);
  // A pending delete belongs to the case that initiated it, not a later scan.
  const scanGeneration = useRef(0);
  const withdrawal = useRef(0);

  // Mirror the site-wide consent banner: granted pre-checks the opt-in,
  // denied pins this scan to local-only.
  useEffect(() => {
    const apply = (state: ConsentState) => {
      if (state !== 'granted') withdrawal.current += 1;
      setConsentLocked(state === 'denied');
      // Both denied and not-yet-decided are local-only. Resetting privacy
      // choices must never leave a previous opt-in latched on.
      setStoreData(consentAllowsStorage(state));
    };
    apply(getConsent());
    const unsubscribe = subscribeConsent(apply);
    return () => {
      unsubscribe();
      scanGeneration.current += 1;
    };
  }, []);

  // Reopen the last case file so returning visitors skip the rescan. Runs after
  // mount on purpose: reading localStorage during render would desync the
  // statically exported HTML.
  useEffect(() => {
    const stored = readStoredScan();
    if (!stored) return;

    setReport(stored.report);
    setDossier(stored.dossier);
    setNetwork(stored.network);
    setSessionId(stored.sessionId);
    setHasProof(Boolean(stored.sessionId && getSessionToken(stored.sessionId)));
    setApiStatus(stored.apiStatus);
    setRestoredAt(stored.savedAt);
    setSource('restored');
    setPhase('complete');
    setProgress(100);
  }, []);

  const startScan = useCallback(() => {
    if (running.current) return;
    running.current = true;
    const generation = ++scanGeneration.current;
    const active = () => scanGeneration.current === generation;
    const initialChoice = withdrawal.current;
    const mayUpload = () => storeData && !consentLocked && initialChoice === withdrawal.current &&
      getConsent() !== 'denied';
    setStatusChecked(false);
    setChecking(false);
    setHasProof(false);
    setDeleting(false);

    setPhase('scanning');
    setProgress(0);
    setEvidence([]);
    setError(null);
    setApiStatus('idle');
    setSource('live');
    setRestoredAt(null);
    setExportUrl(null);
    setNetwork(null);
    evidenceId.current = 0;

    const run = async () => {
      try {
        // Dynamic imports keep the collectors and the valuation engine out of
        // the first-load bundle.
        const sdk = await import('@panopticlick/fingerprint-sdk');
        const { generateValuationReport } = await import('@panopticlick/valuation-engine');

        // Only an opted-in scan collects the second signal set.
        if (!active()) return;
        const corePending = mayUpload() ? collectCoreSignals() : null;

        const fingerprint: FingerprintPayload = await sdk.collectFingerprint({
          debug: process.env.NODE_ENV === 'development',
          consentGiven: Boolean(corePending),
          onProgress: (step, percent) => {
            if (!active()) return;
            setProgress(percent);
            setCurrentStep(step);
            setEvidence((prev) => {
              evidenceId.current += 1;
              return [...prev, { id: evidenceId.current, label: step, percent }];
            });
          },
        });

        if (!active()) return;
        setPhase('analyzing');

        // Local valuation first so the page is never blocked on the network.
        const localReport = generateValuationReport(fingerprint);
        const localDossier = buildDossier(fingerprint, null);

        setReport(localReport);
        setDossier(localDossier);
        setSessionId(fingerprint.meta.sessionId);
        const local = { report: localReport, dossier: localDossier, network: null };
        const upload = mayUpload();
        const saved = writeStoredScan({
          ...local,
          sessionId: fingerprint.meta.sessionId,
          apiStatus: upload ? 'pending' : 'local-only',
        });

        if (!upload) {
          setApiStatus('local-only');
          setPhase('complete');
          return;
        }

        setApiStatus('pending');
        let pendingId: string | null = null;
        // A different tab can clear or replace the pending case during either request.
        const ownsPendingCase = () => {
          if (!saved) return true;
          const current = readStoredScan();
          return current?.sessionId === (pendingId ?? fingerprint.meta.sessionId) &&
            current?.report.meta?.reportId === localReport.meta.reportId;
        };
        try {
          const core = corePending ? await settleCoreSignals(corePending) : null;
          if (!active()) return;
          if (!mayUpload() || !ownsPendingCase()) throw new Error('Storage permission withdrawn');
          const response = await api.scan.submit(fingerprint, {
            consent: true,
            ...(core ? { core } : {}),
            onSessionReady: (id) => {
              if (!active() || !mayUpload() || !ownsPendingCase()) throw new Error('Scan no longer authorized');
              pendingId = id;
              setSessionId(id);
              writeStoredScan({ ...local, sessionId: id, apiStatus: 'pending' });
            },
          });
          if (!active()) return;
          if (response.success !== true || typeof response.stored !== 'boolean') {
            throw new Error('Missing storage confirmation');
          }
          const syncedDossier = buildDossier(fingerprint, response.network);

          setReport(response.report);
          setDossier(syncedDossier);
          setNetwork(response.network);
          setSessionId(response.stored ? response.sessionId : null);
          setStatusChecked(response.stored);
          setHasProof(response.stored && Boolean(getSessionToken(response.sessionId)));
          setApiStatus(response.stored ? 'synced' : 'opted-out');
          if (!response.stored) clearSessionToken(response.sessionId);
          if (ownsPendingCase()) {
            writeStoredScan({
              sessionId: response.stored ? response.sessionId : null,
              apiStatus: response.stored ? 'synced' : 'local-only',
              report: response.report,
              dossier: syncedDossier,
              network: response.network,
            });
          }
        } catch (syncError) {
          if (!active()) return;
          setHasProof(Boolean(pendingId && getSessionToken(pendingId)));
          console.error('[scan] API sync failed', syncError);
          setApiStatus('failed');
          setError('Server storage could not be confirmed — showing the locally computed report.');
        }

        setPhase('complete');
      } catch (scanError) {
        if (!active()) return;
        console.error('[scan] collection failed', scanError);
        setError('Collection failed. Please try again.');
        setCurrentStep('');
        setPhase('idle');
      } finally {
        if (active()) running.current = false;
      }
    };

    void run();
  }, [storeData, consentLocked]);

  const reset = useCallback(() => {
    scanGeneration.current += 1;
    const saved = readStoredScan();
    if (saved?.sessionId === sessionId && saved.report.meta?.reportId === report?.meta.reportId) {
      clearStoredScan();
    }
    if (sessionId) clearSessionToken(sessionId);
    setChecking(false);
    setHasProof(false);
    setStatusChecked(false);
    running.current = false;
    setPhase('idle');
    setProgress(0);
    setCurrentStep('');
    setEvidence([]);
    setReport(null);
    setDossier([]);
    setNetwork(null);
    setSessionId(null);
    setApiStatus('idle');
    setError(null);
    setSource(null);
    setRestoredAt(null);
    setExporting(false);
    setDeleting(false);
    setExportUrl(null);
  }, [report, sessionId]);

  const downloadReport = useCallback(() => {
    if (!report) return;

    const payload = {
      generatedAt: new Date().toISOString(),
      sessionId,
      storage: apiStatus,
      report: {
        meta: report.meta,
        entropy: report.entropy,
        valuation: report.valuation,
        defenses: report.defenses,
      },
      evidence: dossier.map(({ label, value, source: entrySource }) => ({
        label,
        value,
        source: entrySource,
      })),
      network,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `panopticlick-report-${report.meta.reportId}.json`);
    URL.revokeObjectURL(url);
  }, [report, sessionId, apiStatus, dossier, network]);

  const exportFromServer = useCallback(() => {
    if (!sessionId || !hasProof || apiStatus !== 'synced' || exporting || checking || deleting) return;

    const generation = scanGeneration.current;
    setExporting(true);
    setError(null);

    void api.privacy
      .exportData(sessionId)
      .then((res) => {
        if (scanGeneration.current !== generation) return;
        if (!res?.success || !res.exportUrl?.startsWith('data:application/json,')) {
          throw new Error('Invalid session export');
        }
        setExportUrl(res.exportUrl);
        triggerDownload(res.exportUrl, `panopticlick-export-${sessionId}.json`);
      })
      .catch((exportError) => {
        if (scanGeneration.current !== generation) return;
        console.error('[scan] server export failed', exportError);
        setError('Server export failed. Please try again later.');
      })
      .finally(() => {
        if (scanGeneration.current === generation) setExporting(false);
      });
  }, [sessionId, hasProof, apiStatus, exporting, checking, deleting]);

  const checkServer = useCallback(async () => {
    if (!sessionId || !hasProof || checking || deleting || exporting) return;
    const generation = scanGeneration.current;
    setChecking(true);
    setError(null);
    try {
      const exists = await api.scan.status(sessionId);
      if (scanGeneration.current !== generation) return;
      setStatusChecked(exists);
      setApiStatus(exists ? 'synced' : 'failed');
      recordStorage(sessionId, exists ? 'synced' : 'failed');
      if (!exists) setError('No matching site session was found. This cannot confirm removal of every copy.');
    } catch {
      if (scanGeneration.current !== generation) return;
      setStatusChecked(false);
      setError('Session status could not be checked. Keep this case and try again later.');
    } finally {
      if (scanGeneration.current === generation) setChecking(false);
    }
  }, [sessionId, hasProof, checking, deleting, exporting]);

  const deleteFromServer = useCallback(async (): Promise<boolean> => {
    if (!sessionId || !hasProof || apiStatus !== 'synced' || deleting || checking || exporting) return false;

    const generation = scanGeneration.current;
    setDeleting(true);
    setError(null);

    try {
      // A restored case or lost reply is not current proof. Never act on
      // a missing session, a failed check or a superseded case.
      if (!statusChecked) {
        const exists = await api.scan.status(sessionId);
        if (scanGeneration.current !== generation) return false;
        if (!exists) {
          setApiStatus('failed');
          recordStorage(sessionId, 'failed');
          setError('No matching site session was found. This cannot confirm removal of every copy.');
          return false;
        }
      }
      const receipt = await api.privacy.deleteSession(sessionId);
      if (scanGeneration.current !== generation) return false;
      setStatusChecked(false);
      setExportUrl(null);
      if (receipt.analysisDeletionConfirmed !== true) {
        recordStorage(sessionId, 'failed');
        setApiStatus('failed');
        setError('Site session removed. Removal of any separate analysis record is unconfirmed.');
        return false;
      }
      recordStorage(sessionId, 'local-only');
      clearSessionToken(sessionId);
      setHasProof(false);
      setSessionId(null);
      setApiStatus('local-only');
      return true;
    } catch (deleteError) {
      if (scanGeneration.current !== generation) return false;
      setStatusChecked(false);
      console.error('[scan] server deletion failed', deleteError);
      setError('Server deletion could not be confirmed. Please try again later.');
      return false;
    } finally {
      if (scanGeneration.current === generation) setDeleting(false);
    }
  }, [sessionId, hasProof, apiStatus, statusChecked, checking, deleting, exporting]);

  return {
    phase,
    progress,
    currentStep,
    evidence,
    report,
    dossier,
    network,
    sessionId,
    apiStatus,
    error,
    storeData,
    consentLocked,
    source,
    restoredAt,
    hasResult: phase === 'complete' && report !== null,
    exporting,
    deleting,
    checking,
    hasProof,
    statusChecked,
    checkServer,
    exportUrl,
    setStoreData,
    startScan,
    reset,
    downloadReport,
    exportFromServer,
    deleteFromServer,
  };
}
