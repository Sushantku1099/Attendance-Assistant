# VAPID reconnect validation

Status: implemented, deployed, and actual phone delivery confirmed by the user.

## Root cause

The original PWA hardcoded its VAPID public key, and Reconnect Device called subscribe without getSubscription/unsubscribe. It could retain an existing subscription bound to an earlier key. Startup treated any browser subscription as Connected without checking its applicationServerKey. These defects explain the reported push-service key mismatch; the physical phone's old subscription was not directly inspected. Worker registration already overwrote sub:<deviceId>.

## Changes

- pwa/app.js: fetch current public config; validate key; display SHA-256; check local key; await unsubscribe success and absence of old subscription; subscribe fresh; register under same deviceId; validate server receipt; automatically pair; prevent concurrent reconnect clicks; retain pairing controls after linking.
- pwa/sw.js: network fetches with no-store, clean Cache Storage on activation, await activation. Existing push handling and notification click behavior retained.
- pwa/index.html: versioned script URL and fingerprint display.
- pwa/_headers: no-store for static assets.
- worker/src/index.ts: public-only config; unavailable-config 503; reject supplied outdated registration key; overwrite subscription; revoke old token/code/link status; return registration receipt.
- worker/test/reconnect.test.ts: browser-flow, cache, config, overwrite, pairing, and VAPID-signature tests.
- worker/package.json: test and explicit deployment commands.
- worker/wrangler.toml: required secret bindings.
- wrangler.jsonc: separate attendance-notifier-pwa target.
- ../jest.config.js: isolate extension Jest tests from Worker Vitest tests.
- README.md: current setup and deployment instructions.
- VALIDATION.md: this report.

The extension build regenerated dist output. No scheduler source or Web Push AES-128-GCM implementation was changed.

## Tests

- npm test -- --runInBand: 48 passed, 4 suites.
- npm run build: passed.
- Worker npx vitest run: 24 passed, 2 files.
- Signing test verifies the outbound ES256 JWT against the configured public key using a fixed public test vector, not generated production credentials.
- Live health/config: HTTP 200. Config contains only vapidPublicKey.
- Live HTML/app.js/sw.js match local content; app.js Cache-Control is no-store, max-age=0.

## Deployments

API: https://attendance-notifier.sushant1892004.workers.dev
Version: 31835b65-dc21-473c-9a19-6ed59de7947a

PWA: https://attendance-notifier-pwa.sushant1892004.workers.dev
Version: c6b8e1db-e815-4b41-832e-2c8d1dbad505

A default Wrangler deployment initially selected the parent asset config and replaced the API deployment, dropping the latest secret bindings. Recovered all four original secret bindings from version ebeea871-a770-40c5-9b2c-3221448d0f05 through Cloudflare's version inheritance API, then verified normal explicit deployment preserves them. No secret values were read, printed, or regenerated during recovery. Distinct deployment names and required secret declarations prevent recurrence.

## Fingerprint

SHA-256 of decoded uncompressed public key bytes:
65e7e54a2dd5c0007bd4f8ee3a33dc22b45a2e5b8d1383fbe1a34b72703ff5f1

Matches the live Worker config and the deployed PWA's rendered fingerprint in the desktop browser. The fingerprint was read in the desktop PWA; phone delivery with the freshly registered subscription was subsequently confirmed.

## Actual phone test — passed

The user supplied the new pairing code after reconnect. Linked the installed Chrome extension through its Options UI to the same deviceId, `1963fd54-0547-4fdf-bda2-4735757467f4`. Remote KV verification confirmed an enabled subscription updated at `2026-09-19T11:52:52.378Z` with endpoint host `fcm.googleapis.com`.

Sent `/api/v1/notify` from the installed extension context using its stored token without printing the token. Console result: `Reconnect push test HTTP 200 success true`.

Message: “VAPID reconnect verified: fresh phone subscription test.”

User confirmation: “Yes, received on phone”. End-to-end delivery is verified.
