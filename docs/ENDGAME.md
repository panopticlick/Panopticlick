# Confirmed scope — scan storage status (2026-12-23, 11:02 Beijing)

Owner approved the original line's narrow status-only correction (Dec 23 bulk approval). The scan remains a browser-first report with existing explicit opt-in for server storage, as recorded in PROJECT_STATE.md and G-25/G-45.

- Before an opted-in sync is attempted, keep the existing `pending` storage status with the local report. A transport failure or interrupted sync is not proof there is no server copy. A restored pending status is unconfirmed, not an in-progress request.
- Retain old version-2 reports. Historical local-only/missing storage status cannot establish that no upload took place; distinguish it from a new non-opted-in scan when describing it. Successful sync and confirmed deletion retain their existing meaning and controls. Local reset is not server deletion.
- Show only what the recorded result establishes about storage and network-side exhibits. Do not change collection, consent, API, scoring, URLs, data format, stored fields, status enum, download format, or server operations.
- Regression: mocked opt-in success, opt-in rejection before and after a possible commit, interrupted/reopened reports, no opt-in, and existing reset/delete behavior. No real fingerprint, network, identity, or account inputs in tests.

Source change only; same-version project validation and release consent remain separate gates. This document confirms this specific change; other project requirements and held asset-miss work are unaffected.
