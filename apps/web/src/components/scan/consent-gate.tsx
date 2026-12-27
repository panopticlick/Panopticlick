'use client';

import { Button } from '@/components/ui';
import { useScanContext } from './scan-provider';

const COLLECTED_SIGNALS = [
  'Canvas fingerprint',
  'WebGL rendering data',
  'Audio processing signature',
  'Available fonts',
  'Screen characteristics',
  'Browser capabilities',
  'Timezone and locale',
  'Hardware specifications',
];

/**
 * Authorization gate for the in-page scan. Everything runs client-side unless
 * the visitor explicitly opts in to server-side storage.
 */
export function ConsentGate() {
  const { error, storeData, setStoreData, consentLocked, startScan } = useScanContext();

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="rounded-sm border border-alert-red/50 bg-alert-red/10 px-4 py-3 text-sm text-alert-red"
        >
          {error}
        </div>
      )}

      <label className="flex items-start gap-3 rounded-sm border border-paper-300 bg-paper-100 p-4">
        <input
          type="checkbox"
          className="mt-1"
          checked={storeData}
          disabled={consentLocked}
          onChange={(event) => setStoreData(event.target.checked)}
        />
        <span className="space-y-1">
          <span className="block font-serif font-bold">
            Store my scan on the server (optional)
          </span>
          <span className="block text-sm text-ink-200">
            Leave unchecked for a local scan. If enabled, Panopticlick receives
            your scan and may send it to our analysis service. Both process your
            connection IP without storing the raw address. Sessions and individual
            analyses last up to 30 days. Daily counts may be kept for 13 months
            and aggregate statistics may be published.
          </span>
          {consentLocked && (
            <span className="block text-xs text-ink-300">
              You declined data sharing in the site banner, so this scan stays
              local-only. Use &ldquo;Privacy choices&rdquo; in the footer to change that.
            </span>
          )}
        </span>
      </label>

      <div className="flex flex-wrap items-center justify-center gap-4 pt-2">
        <Button variant="primary" size="lg" onClick={startScan}>
          Authorize the investigation
        </Button>
        <span className="font-mono text-xs text-ink-300">
          {storeData ? 'Server storage requested' : 'Local scan'}
        </span>
      </div>
      <p className="text-sm leading-relaxed text-ink-200">
        Online chat is optional. Any case details require a separate opt-in in the chat.
      </p>
      <details className="border-t border-paper-300 pt-3 text-sm">
        <summary className="cursor-pointer font-bold">What can this browser reveal?</summary>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {COLLECTED_SIGNALS.map((signal) => (
            <li key={signal} className="font-mono text-xs">{signal}</li>
          ))}
        </ul>
        <p className="mt-3">Availability depends on browser support and privacy settings.{' '}
          <a className="marker-link" href="/privacy/">Read the full retention policy</a>
        </p>
      </details>
    </div>
  );
}
