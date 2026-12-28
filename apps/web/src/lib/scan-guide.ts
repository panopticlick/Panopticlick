// Public instructions only. Both static formats use this text without reading a case file.
export const guideDate = '2026-12-28';

export const scanGuide = {
  title: 'How to read your scan',
  local: 'Opening the page does not run a scan or grant consent. Use the browser you want to check. Choose Local-only or leave server storage unchecked, then select Authorize the investigation. JavaScript is needed for the scan. You can read this guide without it.',
  evidence: 'The Dossier lists signals your browser exposed during this check, such as screen size, language and canvas rendering. A blocked or missing signal is inconclusive. The entropy score and “1 in N” come from a model. They cannot identify a person, prove tracking or show how many visitors actually match. The simulated ad price illustrates a cost per thousand impressions. No bid, sale or earnings occurred.',
  limits: 'An assistant opening this page cannot measure your browser or IP address, run your fingerprint scan remotely or retrieve a private report. There is no public report lookup. A local report may reopen in the same browser.',
  location: 'In the completed case summary, find Session and read the Storage line. Keep this browser open while you check it. A reopened report shows saved information. If Check server status is available, use it to verify the site session without uploading another scan. Missing access does not prove that no copy exists.',
  outcomes: [
    {
      label: 'Local-only (nothing uploaded)',
      detail: 'This scan ran on your device. The report may be saved in this browser. Scan again clears the local case and its access token.',
    },
    {
      label: 'Stored on server for comparison',
      detail: 'This confirms site storage only. The analysis service checks eligibility for daily counts separately. Some repeat scans are excluded even when the analysis result is stored. Use Export from server or Delete server copy in the same browser.',
    },
    {
      label: 'Permanent opt-out is active',
      detail: 'The submitted scan matched an existing exclusion. This report can still appear locally. The site skipped new storage and separate analysis. Opt-out alone does not confirm deletion of older copies. Deleting one session does not create a permanent opt-out.',
    },
    {
      label: 'Server storage not confirmed',
      detail: 'A timeout or an older report may leave the outcome unknown. A copy may exist. Keep the case open and avoid rescanning to check. If you need help, use the contact on the privacy page.',
    },
  ],
  withdrawal: [
    {
      label: 'Session and analysis record removed',
      detail: 'Only this message confirms removal of both the site session and the separate analysis record. The local report remains available. Previously recorded aggregate counts may remain.',
    },
    {
      label: 'Site session removed',
      detail: 'If the message also says removal of a separate analysis record is unconfirmed, only the site session is confirmed removed. Do not assume every copy is gone.',
    },
    {
      label: 'Server deletion could not be confirmed',
      detail: 'A pending request is not a deletion receipt. Keep the original browser and case open. Use Check server status before retrying Delete server copy. A missing session cannot prove that all copies are gone. Do not clear site data or choose Scan again first. If the control is unavailable or the message persists, use the privacy contact.',
    },
  ],
  controls: 'Use Privacy choices in the footer to change the default for future scans. It does not delete a saved session. Scan again only clears the local case. The server export excludes the separate analysis record.',
  sharing: 'Share only the public guide link and the exact status wording. Keep reports, screenshots, session IDs, tokens, IP addresses, hashes and individual signal values private. Black bars hide details on screen but do not sanitize a download. Online chat sends recent messages. Sharing case estimates requires a separate opt-in.',
};
