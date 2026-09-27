# Production hardening — 2026-09-21

**Acceptance is pending.** The September 19 phone receipt verified the previous release, not this release. No real attendance action was triggered early. The user selected the next intended real action; its saved schedule and the new diagnostic receipt still require confirmation.

## Implementation and security

The existing extension, Hono API, KV subscription backup, PWA and Web Push cryptography remain. One SQLite Durable Object serializes pairing, token revocation, rate counters and notification claims because KV alone cannot guarantee single-use codes or concurrent notification deduplication. It is intentionally a single low-volume coordinator, not a high-throughput service.

- Six-digit cryptographically random pairing codes expire after five minutes, are single-use, and replace the previous code. Device management requires an independently hashed phone ownership credential. Legacy ownership is established with the existing browser subscription as proof.
- Extension tokens are 256-bit random values, stored only in trusted extension-local storage. The server stores SHA-256 hashes, metadata and a single active hash per device. Tokens expire after 90 days; relinking rotates and revokes. Unlink revokes server-side before removing the local credential. Offline unlink pauses sends and retains the credential only for retrying revocation.
- Existing linked tokens migrate on first authenticated use until October 19, 2026 UTC. Migration deletes legacy plaintext indexes. Durable tombstones prevent stale KV replicas from resurrecting revoked tokens. Never-used legacy indexes may remain in KV, but authentication stops accepting them after the deadline; these need administrative cleanup, not logging or export.
- Exact production PWA and extension origins are allowed. Missing Origin is permitted, with bearer authentication still enforced. Per-IP rate limits apply to claim/register/pair/link/unlink/notify; unique notification events also have a per-device budget. This is not a distributed botnet defense.
- Push endpoints, curve keys, dates, event types and payload sizes are validated. `/test` and `/test-device` are removed. `/health` and `/config` expose no private configuration. VAPID secrets were neither replaced nor generated.
- Reconnect proves ownership, unsubscribes the existing subscription, fetches current public config, subscribes anew, replaces server state and requires fresh pairing. Provider 404/410 disables the subscription and revokes its token.
- Notification idempotency lasts seven days. A persisted claim precedes sending. An ambiguous timeout is not automatically resent: avoiding duplicate pushes takes precedence over guaranteed delivery. An acknowledged push service request is **not** proof that a phone displayed it.
- PushClient makes at most two bounded attempts for retryable failures. Notification results are stored separately from attendance results. There is no unbounded background outbox. Phone offline delivery depends on the push provider's TTL.
- Scheduler retains authoritative date/calendar/holiday/leave/normal-button checks and requires the expected DOM transition on the same date. A persistent PENDING lock prevents a second click after an uncertain action or restart. A human must inspect uncertain attendance before any recovery; never delete a same-day lock blindly.
- Chrome must be running and awake during the scheduled minute. Alarms are recreated if missing, but missed attendance actions are not backfilled after sleep. Settings/tokens/locks persist in local storage. Physical Chrome restart and sleep/wake acceptance remain pending.
- PWA assets are network-only/no-store, with a versioned script reference and cache cleanup during service-worker activation. Existing open pages must reload once to execute this release. The PWA has no manual send button. Extension Options has an explicit diagnostic using NotificationService → PushClient.

## Validation and deployments

- `npm test`: extension suite; final counts recorded below after final regression.
- `npm run build`: passed. Root and Worker `npx tsc --noEmit`: passed.
- Worker `npx vitest run`: 88 tests, including 20 PWA tests, six independent crypto tests and a real workerd/SQLite concurrency/restart test.
- Crypto tests verify JWT signatures and independently decrypt RFC 8291/AES-128-GCM framing with test-only keys. No production secret values are printed.
- Secret scan covered source, docs, tests and configuration excluding dependency/build/cache directories: no real embedded secret found; `.env.example` matches were placeholders. No sensitive logging found.
- API version: `ffae4241-28d9-4794-8359-dd6c233379b4`.
- PWA version: `51867c6b-a156-41c2-8122-c37f7449e970`.
- Production health/config: HTTP 200. Config has exactly `vapidPublicKey`; SHA-256 of decoded key bytes: `65e7e54a2dd5c0007bd4f8ee3a33dc22b45a2e5b8d1383fbe1a34b72703ff5f1` (unchanged).
- Public test endpoints: 404; unauthenticated notify: 401; untrusted Origin: 403.
- Deployed index/app/service-worker/manifest/install icons match local bytes and return `Cache-Control: no-store, max-age=0`.
- New extension diagnostic receipt, current phone fingerprint, physical browser restart and controlled scheduled attendance/desktop/phone result: **pending**. Do not call this release production accepted until those pass.

## Separate deployment commands

From repository root:

```sh
npm test
npm run build
cd attendance-notifier/worker
npx vitest run
npx tsc --noEmit
npx wrangler deploy --config wrangler.toml
cd ..
./worker/node_modules/.bin/wrangler deploy --config wrangler.pwa.jsonc
```

The ambiguous parent `wrangler.jsonc` was renamed to `wrangler.pwa.jsonc`. API target is `attendance-notifier`; assets target is `attendance-notifier-pwa`. Preserve the four existing secret bindings. Never run secret generation/rotation as a reconnect fix.

## Recovery and rollback

This release introduces a Durable Object class. Cloudflare does not support direct rollback across that class lifecycle migration. In addition, old code cannot authenticate tokens already migrated to hashes. Therefore reverting only the old API version is **not a safe full rollback**. Keep the coordinator and data, and apply a corrective deployment. See [Cloudflare rollback limitations](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).

For a later code-only regression, restore this release's Worker checkpoint (only when no later resource/class migration intervenes):

```sh
cd '/Users/sushantsagar/Documents/Sushant Personal Documents/Attendance-Assistant/attendance-notifier/worker'
npx wrangler rollback ffae4241-28d9-4794-8359-dd6c233379b4 --config wrangler.toml --message 'Restore September 21 hardening checkpoint'
```

Restore this release's PWA checkpoint independently:

```sh
cd '/Users/sushantsagar/Documents/Sushant Personal Documents/Attendance-Assistant/attendance-notifier'
./worker/node_modules/.bin/wrangler rollback 51867c6b-a156-41c2-8122-c37f7449e970 --config wrangler.pwa.jsonc --message 'Restore September 21 PWA checkpoint'
```

For an extension-only regression, the pre-hardening build is preserved in `.releases/pre-hardening-source.tgz`. Extract to a separate directory, inspect its `dist`, then copy that `dist` over the currently loaded extension directory and reload the extension. Do not uninstall it or clear local storage (that loses token/settings/locks). Do not roll back during a pending attendance action. The hardened Worker accepts the existing token, but the old extension lacks the new safety improvements; prefer a corrective build.

The old PWA checkpoint `6f99dd7e-310c-4434-9bfe-b7ca5ec969a0` predates device ownership authentication. Restoring it would break management/reconnect with the new API and is not recommended. Source snapshot restoration alone does not roll back KV/SQLite data or Cloudflare secrets. Never delete the coordinator or restore old plaintext-token indexes to undo revocation.

After any rollback or corrective deployment, recheck health/config fingerprint, authenticated diagnostic phone receipt and duplicate protection before resuming acceptance testing.
