/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScanProvider, useScanContext } from '../src/components/scan/scan-provider';
import { ScanSection } from '../src/components/home/scan-section';
import { DossierSection } from '../src/components/home/dossier-section';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  deleteSession: vi.fn(),
  clearSessionToken: vi.fn(),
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
  return <>
    <button onClick={() => scan.setStoreData(true)}>Opt in</button>
    <button onClick={scan.startScan}>Run mock scan</button>
    <button onClick={scan.reset}>Clear mock report</button>
    <output data-testid="api-status">{scan.apiStatus}</output>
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
  report: mocks.report, sessionId: 'synthetic-remote', network: { synthetic: true },
};

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  mocks.submit.mockReset();
  mocks.deleteSession.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('scan storage interpretation', () => {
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

  it('keeps successful sync and acknowledged deletion distinct from local-only', async () => {
    mocks.submit.mockResolvedValue(syncedResponse);
    mocks.deleteSession.mockResolvedValue(undefined);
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
    await readStatus('Server copy deleted; this report stays only in this browser');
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
