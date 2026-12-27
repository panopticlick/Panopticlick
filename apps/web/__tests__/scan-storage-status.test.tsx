/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScanProvider, useScanContext } from '../src/components/scan/scan-provider';
import { ScanSection } from '../src/components/home/scan-section';
import { DossierSection } from '../src/components/home/dossier-section';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  deleteSession: vi.fn(),
  clearSessionToken: vi.fn(),
  collectCore: vi.fn(async () => ({ schema: 'signals.v1', signals: {} })),
  report: {
    meta: { reportId: 'synthetic-report', generatedAt: '2026-12-23T00:00:00Z' },
    entropy: { totalBits: 8 },
    valuation: { averageCPM: 1, annualValue: 2 },
    defenses: { score: 50, overallTier: 'sample' },
  },
}));

// No real signal collection, identity, network or server operations.
vi.mock('@panopticlick/fingerprint-sdk', () => ({
  collectFingerprint: async () => ({ meta: { sessionId: 'synthetic-local' } }),
}));
vi.mock('../src/lib/core-signals', () => ({
  collectCoreSignals: mocks.collectCore,
  settleCoreSignals: (pending: Promise<unknown>) => pending,
}));
vi.mock('@panopticlick/valuation-engine', () => ({
  generateValuationReport: () => mocks.report,
}));
vi.mock('../src/lib/api-client', () => ({
  api: {
    scan: { submit: mocks.submit },
    privacy: { deleteSession: mocks.deleteSession },
  },
  clearSessionToken: mocks.clearSessionToken,
}));
vi.mock('../src/lib/dossier', () => ({
  buildDossier: (_input: unknown, network: unknown) => network
    ? [{ id: 'sample', source: 'network', label: 'Mock exhibit', value: 'sample', note: '' }]
    : [],
}));
vi.mock('../src/lib/consent', () => ({
  getConsent: () => 'unset',
  consentAllowsStorage: () => false,
  subscribeConsent: () => () => {},
}));
vi.mock('../src/components/scan/consent-gate', () => ({ ConsentGate: () => null }));
vi.mock('../src/components/scan/scan-progress', () => ({ ScanProgress: () => null }));
vi.mock('../src/components/home/scroll', () => ({ scrollToSection: vi.fn() }));

const key = 'panopticlick:lastScan';
const stored = () => JSON.parse(window.localStorage.getItem(key) ?? 'null');
const readStatus = (text: string) => screen.findByText(text, { exact: false });
function Controls() {
  const scan = useScanContext();
  const [deleteResult, setDeleteResult] = useState<boolean | null>(null);
  return <>
    <button onClick={() => scan.setStoreData(true)}>Opt in</button>
    <button onClick={scan.startScan}>Run mock scan</button>
    <button onClick={scan.reset}>Clear mock report</button>
    <button onClick={() => { void scan.deleteFromServer().then(setDeleteResult); }}>Delete mock report</button>
    <output data-testid="api-status">{scan.apiStatus}</output>
    <output data-testid="delete-result">{String(deleteResult)}</output>
    <output data-testid="deleting">{String(scan.deleting)}</output>
    <output data-testid="session-id">{scan.sessionId}</output>
    <output data-testid="error">{scan.error}</output>
  </>;
}
function mount() {
  return render(<ScanProvider>
    <Controls />
    <ScanSection />
    <DossierSection />
  </ScanProvider>);
}
function start(optedIn: boolean) {
  if (optedIn) fireEvent.click(screen.getByRole('button', { name: 'Opt in' }));
  fireEvent.click(screen.getByRole('button', { name: 'Run mock scan' }));
}
function seed(apiStatus?: string) {
  window.localStorage.setItem(key, JSON.stringify({
    version: 2, savedAt: 1, sessionId: 'synthetic-local',
    ...(apiStatus === undefined ? {} : { apiStatus }),
    report: mocks.report, dossier: [], network: null,
  }));
}
const syncedResponse = {
  success: true, stored: true,
  report: mocks.report, sessionId: 'synthetic-remote', network: { synthetic: true },
};
const confirmedRemoval = { analysisDeletionConfirmed: true };
function deferredDelete() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise: promise.then(() => confirmedRemoval), resolve, reject };
}

// The report sections use Framer Motion's viewport hooks; jsdom has no
// IntersectionObserver. Deliver a synthetic visible entry, as in the
// isolated viewport fixture, without touching storage or network mocks.
class FixtureObserver {
  private readonly targets = new Set<Element>();
  readonly root: Element | Document | null;
  readonly rootMargin: string;
  readonly thresholds = [0];

  constructor(
    private readonly callback: (entries: IntersectionObserverEntry[], observer: FixtureObserver) => void,
    options: IntersectionObserverInit = {},
  ) {
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? '0px';
  }

  observe(target: Element) {
    this.targets.add(target);
    queueMicrotask(() => {
      if (!this.targets.has(target)) return;
      const box = target.getBoundingClientRect();
      this.callback([{
        target, isIntersecting: true, intersectionRatio: 1, time: 0,
        rootBounds: null, boundingClientRect: box, intersectionRect: box,
      }], this);
    });
  }

  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); }
  takeRecords(): IntersectionObserverEntry[] { return []; }
}

beforeEach(() => {
  if (!globalThis.IntersectionObserver) vi.stubGlobal('IntersectionObserver', FixtureObserver);
  window.localStorage.clear();
  vi.clearAllMocks();
  mocks.submit.mockReset();
  mocks.deleteSession.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('scan storage interpretation', () => {
  it('collects and sends the second signal set only for an opted-in scan', async () => {
    const view = mount();
    start(false);
    await readStatus('local-only (nothing uploaded)');
    expect(mocks.collectCore).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
    view.unmount();

    window.localStorage.clear();
    mocks.submit.mockResolvedValue(syncedResponse);
    mount();
    start(true);
    await readStatus('stored on server for comparison');
    expect(mocks.collectCore).toHaveBeenCalledTimes(1);
    expect(mocks.submit.mock.calls[0]![1]).toEqual({
      consent: true,
      core: { schema: 'signals.v1', signals: {} },
    });
  });

  it.each([false, true])('keeps rejected opt-in sync unconfirmed (modeled commit=%s)', async (commitsBeforeReject) => {
    let modeledCommit = false;
    let rejectSubmit!: (error: Error) => void;
    mocks.submit.mockImplementation(() => new Promise((_resolve, reject) => {
      rejectSubmit = (error) => {
        modeledCommit = commitsBeforeReject;
        reject(error);
      };
    }));
    const view = mount();
    start(true);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    expect(stored().apiStatus).toBe('pending');
    expect(Object.keys(stored()).sort()).toEqual([
      'apiStatus', 'dossier', 'network', 'report', 'savedAt', 'sessionId', 'version',
    ]);
    expect(stored().version).toBe(2);
    rejectSubmit(new Error('synthetic transport rejection'));
    await readStatus('Server storage not confirmed');
    expect(modeledCommit).toBe(commitsBeforeReject);
    expect(screen.getByTestId('api-status').textContent).toBe('failed');
    expect(screen.queryByText(/nothing uploaded/)).toBeNull();
    expect(await screen.findByText(/network-side result unavailable/)).toBeTruthy();

    view.unmount();
    mount();
    await readStatus('Server storage not confirmed');
    expect(screen.getByTestId('api-status').textContent).toBe('failed');
    expect(stored().report).toEqual(mocks.report);
    expect(screen.queryByText(/nothing uploaded/)).toBeNull();
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });

  it('gives never-uploaded status only to a new local scan and keeps its report on reopen', async () => {
    const view = mount();
    start(false);
    await readStatus('local-only (nothing uploaded)');
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(stored().apiStatus).toBe('local-only');
    view.unmount();
    mount();
    await readStatus('Server storage not confirmed');
    expect(stored().report).toEqual(mocks.report);
    expect(screen.queryByText(/nothing uploaded/)).toBeNull();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it.each(['pending', 'local-only', undefined])('does not infer prior storage from legacy %s', async (status) => {
    seed(status);
    mount();
    await readStatus('Server storage not confirmed');
    expect(screen.queryByText(/nothing uploaded/)).toBeNull();
    expect(stored().report).toEqual(mocks.report);
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(screen.getByTestId('api-status').textContent).toBe(status === 'pending' ? 'failed' : 'local-only');
  });

  it('distinguishes a permanent opt-out from a local scan and a stored session', async () => {
    mocks.submit.mockResolvedValue({ ...syncedResponse, stored: false });
    mount();
    start(true);
    await readStatus('Your permanent opt-out is active');
    expect(screen.getByText(/does not confirm deletion of earlier scans/)).toBeTruthy();
    expect(screen.getByText('Estimated rarity')).toBeTruthy();
    expect(screen.getByText('Simulated ad price')).toBeTruthy();
    expect(screen.queryByText(/nothing uploaded|stored on server for comparison/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete server copy' }).hasAttribute('disabled')).toBe(true);
    expect(stored()).toMatchObject({ apiStatus: 'local-only', sessionId: null });
    expect(mocks.clearSessionToken).toHaveBeenCalledOnce();
  });

  it('keeps a missing storage acknowledgement unconfirmed', async () => {
    mocks.submit.mockResolvedValue({ ...syncedResponse, stored: undefined });
    mount();
    start(true);
    await readStatus('Server storage not confirmed');
    expect(stored().report).toEqual(mocks.report);
  });

  it('reports only the session removal if analysis is unconfirmed', async () => {
    mocks.submit.mockResolvedValue(syncedResponse);
    mocks.deleteSession.mockResolvedValue({ analysisDeletionConfirmed: false });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mount();
    start(true);
    await readStatus('stored on server for comparison');
    fireEvent.click(screen.getByRole('button', { name: 'Delete server copy' }));
    expect((await screen.findByRole('alert')).textContent).toContain('separate analysis record is unconfirmed');
    expect(screen.queryByText(/Session and analysis record removed/)).toBeNull();
  });

  it('keeps successful sync and acknowledged deletion distinct from local-only', async () => {
    mocks.submit.mockResolvedValue(syncedResponse);
    mocks.deleteSession.mockResolvedValue(confirmedRemoval);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const view = mount();
    start(true);
    await readStatus('stored on server for comparison');
    expect(stored().apiStatus).toBe('synced');
    expect(await screen.findByText(/1 from the network side/)).toBeTruthy();

    view.unmount();
    const reopened = mount();
    await readStatus('stored on server for comparison');
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Delete server copy' }));
    await readStatus('Session and analysis record removed');
    expect(mocks.deleteSession).toHaveBeenCalledTimes(1);
    expect(mocks.deleteSession).toHaveBeenCalledWith('synthetic-remote');
    expect(stored().network).toEqual(syncedResponse.network);
    expect(screen.queryByText(/nothing uploaded/)).toBeNull();

    reopened.unmount();
    mount();
    await readStatus('Server storage not confirmed');
    expect(stored().report).toEqual(mocks.report);
    expect(stored().network).toEqual(syncedResponse.network);
  });

  it.each([
    { resetFirst: true, rejects: false },
    { resetFirst: true, rejects: true },
    { resetFirst: false, rejects: false },
    { resetFirst: false, rejects: true },
  ])('ignores a stale deletion after a new scan (reset=$resetFirst, rejects=$rejects)', async ({ resetFirst, rejects }) => {
    const nextResponse = {
      success: true, stored: true,
      report: { ...mocks.report, meta: { ...mocks.report.meta, reportId: 'synthetic-report-b' } },
      sessionId: 'synthetic-remote-b',
      network: { synthetic: 'b' },
    };
    const firstDelete = deferredDelete();
    const nextDelete = deferredDelete();
    mocks.submit.mockResolvedValueOnce(syncedResponse).mockResolvedValueOnce(nextResponse);
    mocks.deleteSession.mockReturnValueOnce(firstDelete.promise).mockReturnValueOnce(nextDelete.promise);
    mount();
    start(true);
    await readStatus('stored on server for comparison');
    fireEvent.click(screen.getByRole('button', { name: 'Delete mock report' }));
    expect(mocks.deleteSession).toHaveBeenCalledWith(syncedResponse.sessionId);
    expect(screen.getByTestId('deleting').textContent).toBe('true');

    if (resetFirst) fireEvent.click(screen.getByRole('button', { name: 'Clear mock report' }));
    start(true);
    await waitFor(() => {
      expect(stored()?.sessionId).toBe(nextResponse.sessionId);
      expect(screen.getByTestId('session-id').textContent).toBe(nextResponse.sessionId);
      expect(screen.getByTestId('api-status').textContent).toBe('synced');
      expect(screen.getByTestId('deleting').textContent).toBe('false');
    });
    const beforeLateDelete = stored();
    const tokenClears = mocks.clearSessionToken.mock.calls.length;

    // An independent delete of B can already be pending when A settles.
    fireEvent.click(screen.getByRole('button', { name: 'Delete mock report' }));
    expect(mocks.deleteSession).toHaveBeenNthCalledWith(2, nextResponse.sessionId);
    await act(async () => {
      if (rejects) firstDelete.reject(new Error('synthetic stale deletion rejection'));
      else firstDelete.resolve();
    });
    expect(screen.getByTestId('delete-result').textContent).toBe('false');
    expect(screen.getByTestId('deleting').textContent).toBe('true');
    expect(screen.getByTestId('session-id').textContent).toBe(nextResponse.sessionId);
    expect(screen.getByTestId('api-status').textContent).toBe('synced');
    expect(screen.getByTestId('error').textContent).toBe('');
    expect(mocks.clearSessionToken).toHaveBeenCalledTimes(tokenClears);
    expect(stored()).toEqual(beforeLateDelete);

    await act(async () => { nextDelete.resolve(); });
    expect(screen.getByTestId('delete-result').textContent).toBe('true');
    expect(screen.getByTestId('deleting').textContent).toBe('false');
    expect(mocks.clearSessionToken).toHaveBeenCalledTimes(tokenClears + 1);
    expect(stored()).toMatchObject({
      sessionId: null, apiStatus: 'local-only', report: nextResponse.report, network: nextResponse.network,
    });
  });

  it('keeps a current rejected deletion retryable without losing the synced report', async () => {
    const deletion = deferredDelete();
    mocks.submit.mockResolvedValue(syncedResponse);
    mocks.deleteSession.mockReturnValue(deletion.promise);
    mount();
    start(true);
    await readStatus('stored on server for comparison');
    const beforeDelete = stored();
    fireEvent.click(screen.getByRole('button', { name: 'Delete mock report' }));
    await act(async () => { deletion.reject(new Error('synthetic current deletion rejection')); });
    expect(screen.getByTestId('delete-result').textContent).toBe('false');
    expect(screen.getByTestId('deleting').textContent).toBe('false');
    expect(screen.getByTestId('error').textContent).toMatch(/Server deletion could not be confirmed/);
    expect(screen.getByTestId('api-status').textContent).toBe('synced');
    expect(mocks.clearSessionToken).not.toHaveBeenCalled();
    expect(stored()).toEqual(beforeDelete);
  });

  it('clears local storage without claiming or performing server deletion', async () => {
    mocks.submit.mockResolvedValue(syncedResponse);
    mount();
    start(true);
    await readStatus('stored on server for comparison');
    fireEvent.click(screen.getByRole('button', { name: 'Clear mock report' }));
    expect(stored()).toBeNull();
    expect(mocks.deleteSession).not.toHaveBeenCalled();
  });
});
