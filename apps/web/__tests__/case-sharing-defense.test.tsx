/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '../src/components/ai/chat-panel';
import { AgentDebriefSection } from '../src/components/home/agent-debrief-section';
import { DefenseSection } from '../src/components/home/defense-section';
import { ConsentGate } from '../src/components/scan/consent-gate';
import { ScanProvider, useScanContext } from '../src/components/scan/scan-provider';
import PrivacyPage from '../src/app/privacy/page';

const { chat, deleteSession, forbiddenFetch } = vi.hoisted(() => ({
  chat: vi.fn(),
  deleteSession: vi.fn(),
  forbiddenFetch: vi.fn(() => { throw new Error('Unexpected network in DOM test'); }),
}));

vi.mock('@/lib/api-client', () => ({
  APIError: class extends Error {},
  api: { ai: { chat }, privacy: { deleteSession }, scan: { status: async () => true } },
  clearSessionToken: vi.fn(),
  getSessionToken: () => 'synthetic-proof',
}));

vi.mock('@panopticlick/fingerprint-sdk', () => ({
  collectFingerprint: async () => ({ meta: { sessionId: 'synthetic-unshared' } }),
}));
vi.mock('@panopticlick/valuation-engine', () => ({
  generateValuationReport: () => makeReport('new-synthetic-case'),
}));
vi.mock('@/lib/dossier', () => ({ buildDossier: () => [] }));

vi.mock('framer-motion', async () => {
  const React = await import('react');
  type MotionProps = React.ComponentPropsWithoutRef<'div'> & {
    initial?: unknown;
    animate?: unknown;
    transition?: unknown;
    whileInView?: unknown;
    viewport?: unknown;
  };
  const Div = React.forwardRef<HTMLDivElement, MotionProps>(function MockMotionDiv(
    { initial, animate, transition, whileInView, viewport, ...props }, ref
  ) {
    return React.createElement('div', { ...props, ref });
  });
  return { motion: { div: Div }, useReducedMotion: () => true };
});

const metrics = { entropyBits: 17, averageCPM: 1, defenseScore: 40, personas: ['Synthetic'] };
const option = () => screen.getByRole<HTMLInputElement>('checkbox', { name: /also send this case/i });
const quick = () => fireEvent.click(screen.getByRole('button', { name: 'What is entropy?' }));
const manual = (question: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Ask the agent a question' }), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
};
const reply = (content: string) => ({ message: { id: content, role: 'assistant', content } });

beforeEach(() => {
  localStorage.clear();
  chat.mockReset().mockImplementation(async () => ({
    message: {
      id: `synthetic-reply-${chat.mock.calls.length}`,
      role: 'assistant',
      content: 'Synthetic general reply',
    },
  }));
  deleteSession.mockReset().mockResolvedValue({ analysisDeletionConfirmed: true });
  forbiddenFetch.mockClear();
  vi.stubGlobal('fetch', forbiddenFetch);
});

afterEach(() => {
  cleanup();
  expect(forbiddenFetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('separate case sharing for online AI', () => {
  it.each([false, true])('handles quick and manual questions with case sharing %s', async (share) => {
    render(<ChatPanel context={metrics} />);
    expect(option().checked).toBe(false);
    if (share) fireEvent.click(option());
    quick();
    await screen.findByText('Synthetic general reply');
    expect(chat).toHaveBeenNthCalledWith(1, [{ role: 'user', content: 'What is entropy?' }], share ? metrics : undefined);
    manual('Synthetic follow-up');
    expect(chat.mock.calls[1][0]).toEqual([
      { role: 'user', content: 'What is entropy?' },
      { role: 'assistant', content: 'Synthetic general reply' },
      { role: 'user', content: 'Synthetic follow-up' },
    ]);
    expect(chat.mock.calls[1][1]).toEqual(share ? metrics : undefined);
    await waitFor(() => expect(option().disabled).toBe(false));
  });

  it.each([false, true])('retries a failed question with case sharing %s', async (share) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chat.mockRejectedValueOnce(new Error('Synthetic offline failure'));
    render(<ChatPanel context={metrics} />);
    if (share) fireEvent.click(option());
    manual('Synthetic retry question');
    const retry = await screen.findByRole('button', { name: 'Retry question: Synthetic retry question' });
    fireEvent.click(retry);
    await screen.findByText('Synthetic general reply');
    expect(chat.mock.calls).toEqual(Array.from({ length: 2 }, () => [
      [{ role: 'user', content: 'Synthetic retry question' }], share ? metrics : undefined,
    ]));
  });

  it('unticking discards case-derived replies and sends a clean context-free transcript', async () => {
    chat.mockResolvedValueOnce(reply('Synthetic reply containing case data'));
    render(<ChatPanel context={metrics} />);
    fireEvent.click(option());
    quick();
    await screen.findByText('Synthetic reply containing case data');
    fireEvent.click(option());
    expect(within(screen.getByRole('log')).queryByText('Synthetic reply containing case data')).toBeNull();
    manual('Synthetic standalone question');
    expect(chat).toHaveBeenNthCalledWith(2, [{ role: 'user', content: 'Synthetic standalone question' }], undefined);
    await screen.findByText('Synthetic general reply');
  });

  it('unticking drops a pending retry rather than replaying a contaminated transcript', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chat.mockRejectedValueOnce(new Error('Synthetic offline failure'));
    render(<ChatPanel context={metrics} />);
    fireEvent.click(option());
    quick();
    await screen.findByRole('button', { name: /retry question/i });
    fireEvent.click(option());
    expect(screen.queryByRole('button', { name: /retry question/i })).toBeNull();
    quick();
    await screen.findByText('Synthetic general reply');
    expect(chat).toHaveBeenNthCalledWith(2, [{ role: 'user', content: 'What is entropy?' }], undefined);
  });
});

function makeReport(reportId: string, vpn = false) {
  return {
    meta: { reportId },
    entropy: { totalBits: 17 },
    valuation: { averageCPM: 1, personas: [{ name: 'Synthetic' }] },
    comparison: { similarDevices: { oneIn: 2 }, overallUniqueness: { description: 'Synthetic' } },
    defenses: {
      score: 40, overallTier: 'basic',
      adBlocker: { detected: false, strength: 'none' },
      privacyHeaders: { globalPrivacyControl: false, doNotTrack: false },
      fingerprintProtection: { level: 'basic' },
      networkPrivacy: { vpnDetected: vpn, torDetected: false },
      recommendations: [],
    },
  };
}
function restoreCase(synced: boolean, vpn = false) {
  localStorage.setItem('panopticlick:lastScan', JSON.stringify({
    version: 2, apiStatus: synced ? 'synced' : 'local-only',
    sessionId: synced ? 'synthetic-saved-case' : null,
    report: makeReport('restored-synthetic-case', vpn), dossier: [],
    network: synced ? { isVPN: vpn, isTor: false } : null,
  }));
}
function Actions() {
  const { apiStatus, report, reset, startScan, deleteFromServer } = useScanContext();
  return <>
    <output aria-label="Case identifier">{report?.meta.reportId ?? 'none'}</output>
    <output aria-label="Store status">{apiStatus}</output>
    <button onClick={reset}>Reset test scan</button>
    <button onClick={startScan}>Start synthetic scan</button>
    <button onClick={() => void deleteFromServer()}>Delete server copy</button>
  </>;
}

describe('case reset and available defense observations', () => {
  it('new case resets opt-in and transcript, including after a restored case', async () => {
    restoreCase(true);
    chat.mockResolvedValueOnce(reply('Synthetic prior case reply'));
    render(<ScanProvider><Actions /><AgentDebriefSection /></ScanProvider>);
    fireEvent.click(option());
    quick();
    await screen.findByText('Synthetic prior case reply');
    fireEvent.click(screen.getByRole('button', { name: 'Reset test scan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start synthetic scan' }));
    await screen.findByText('new-synthetic-case');
    expect(option().checked).toBe(false);
    expect(screen.queryByText('Synthetic prior case reply')).toBeNull();
    quick();
    await screen.findByText('Synthetic general reply');
    expect(chat).toHaveBeenNthCalledWith(2, [{ role: 'user', content: 'What is entropy?' }], undefined);
  });

  it('restores a measured scan and keeps its network evidence after deleting the server copy', async () => {
    restoreCase(true, true);
    render(<ScanProvider><Actions /><DefenseSection /></ScanProvider>);
    await screen.findByText('VPN signal detected');
    fireEvent.click(screen.getByRole('button', { name: 'Delete server copy' }));
    await screen.findByText('local-only');
    expect(deleteSession).toHaveBeenCalledWith('synthetic-saved-case');
    expect(screen.getByText('VPN signal detected')).toBeTruthy();
    const value = screen.getByRole('progressbar', { name: /protection score/i });
    expect(value.getAttribute('aria-valuenow')).toBe('40');
    const saved = JSON.parse(localStorage.getItem('panopticlick:lastScan') ?? '{}');
    expect(saved).toMatchObject({ sessionId: null, apiStatus: 'local-only', network: { isVPN: true } });
  });

  it('indicates modeled local checks without implying they were measured', async () => {
    restoreCase(false);
    render(<ScanProvider><DefenseSection /></ScanProvider>);
    const network = (await screen.findByText('Network exposure')).closest('li');
    const blocker = screen.getByText('Ad and tracker blocking').closest('li');
    if (!network || !blocker) throw new Error('Expected field check rows');
    expect(within(network).getByText(/^Not assessed/)).toBeTruthy();
    expect(within(network).getByText('Modeled')).toBeTruthy();
    expect(within(blocker).getByText(/^Not verified/)).toBeTruthy();
    expect(within(blocker).getByText('Modeled')).toBeTruthy();
  });

  it('restores a measured no-signal result without calling it unmeasured', async () => {
    restoreCase(true);
    render(<ScanProvider><DefenseSection /></ScanProvider>);
    await screen.findByText('No VPN or Tor signal detected by the network check');
    expect(screen.queryByText(/^Not assessed — local report/)).toBeNull();
  });

  it('separates scan storage from online AI in the gate and privacy copy', () => {
    render(<><ScanProvider><ConsentGate /></ScanProvider><PrivacyPage /></>);
    expect(screen.queryByText(/100% local/)).toBeNull();
    expect(screen.getByText(/Any case details require a separate opt-in in the chat/)).toBeTruthy();
    expect(screen.getByText(/Case details are not included unless you separately opt in for that case/)).toBeTruthy();
  });
});
