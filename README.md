<h1 align="center">
  <img src="docs/showcase/cover.jpg" alt="Attendance Assistant — Sushant-OS scheduling and phone alerts" width="100%">
</h1>

<h3 align="center">Scheduled Punch In and Punch Out with dashboard verification</h3>

<p align="center">
  <a href="https://developer.chrome.com/docs/extensions/"><img alt="Chrome Manifest V3" src="https://img.shields.io/badge/Chrome-Manifest_V3-4285F4?style=flat-square&amp;logo=googlechrome&amp;logoColor=white"></a>
  <a href="https://www.typescriptlang.org/"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-Extension-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white"></a>
  <a href="https://developers.cloudflare.com/workers/"><img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers-F38020?style=flat-square&amp;logo=cloudflare&amp;logoColor=white"></a>
  <a href="#phone-notifications"><img alt="Web Push with VAPID" src="https://img.shields.io/badge/Web_Push-VAPID-7355B1?style=flat-square"></a>
</p>

<p align="center">
  <a href="#app-preview">App preview</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#verification">Verification</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#phone-notifications">Phone setup</a> ·
  <a href="#troubleshooting">Troubleshooting</a>
</p>

Attendance Assistant is a Sushant-OS Chrome extension. It reuses your signed-in Chrome session, checks the website's date and attendance state, and reads the dashboard after a scheduled action to verify the result. Desktop alerts and optional phone notifications report the outcome.

## App preview

| Chrome extension popup | Phone linking in Extension Options |
| :---: | :---: |
| <a href="docs/showcase/extension-popup.png"><img src="docs/showcase/extension-popup.png" alt="Extension popup showing the working-day status, Punch In and Punch Out schedule, and sample activity logs" width="320"></a> | <a href="docs/showcase/extension-options.png"><img src="docs/showcase/extension-options.png" alt="Extension Options showing the empty six-digit pairing field and Link Phone button" width="400"></a> |
| Set attendance times, toggle automation, and review activity. | Pair your phone, revoke a link, or send a diagnostic notification. |

*Screenshots of the original extension UI rendered locally with demo data.*

Use the phone app to enable Web Push, generate a pairing code, or reconnect your device. [Open the phone app](https://attendance-notifier-pwa.sushant1892004.workers.dev)

| Dashboard checks | One click per action | Independent alerts |
| --- | --- | --- |
| The extension uses the website date and skips holidays and leave. A visible **Holiday** badge takes priority over the calendar cell. | The scheduler saves a persistent lock before it clicks. It verifies the same-date result with up to ten read-only checks. | A delivery failure leaves verified attendance marked **SUCCESS**. The phone app receives encrypted Web Push from the Worker. |

## Architecture

### Attendance decision

```mermaid
flowchart TD
    A["Chrome alarm"] --> B["Prepare attendance dashboard"]
    B --> C{"Schedule and website checks pass?"}
    C -->|No| D["Skip or report the blocking condition"]
    C -->|Yes| E["Save PENDING lock"]
    E --> F["Click the visible button once"]
    F --> G{"Expected same-date DOM state?"}
    G -->|Verified within 10 reads| H["Save SUCCESS and notify"]
    G -->|Verification exhausted| I["Keep PENDING and report failure"]
```

### Notification delivery

```mermaid
flowchart LR
    Result["Attendance outcome"] --> Desktop["Chrome desktop alert"]
    Result --> Client["Extension PushClient"]
    Client -->|Authenticated event| Worker["Cloudflare Worker"]
    Worker -->|Encrypted Web Push| Provider["Push provider"]
    Provider --> PWA["Phone PWA service worker"]
```

| Component | Responsibility |
| --- | --- |
| Background service worker | Registers alarm listeners synchronously and routes extension messages |
| Dashboard preparation | Coordinates tab reuse, creation, readiness, and login detection |
| Scheduler | Owns timing, safety checks, locks, and verification |
| Content script | Reads website DOM and executes only explicitly requested, guarded UI actions |
| Popup | Shows automation settings, current status, and recent logs |
| Options | Manages phone pairing, unlinking, and notification diagnostics |
| Cloudflare Worker | Authenticates requests, manages lifecycle state, deduplicates events, and sends Web Push |
| Phone PWA | Registers a subscription and displays notifications through its service worker |

The backend uses a SQLite-backed Durable Object to serialize security and idempotency operations. KV supports legacy migration and subscription backup. The existing VAPID and AES-128-GCM Web Push implementation provides push authentication and encryption.

## Verification

| Check | Recorded result |
| --- | --- |
| Extension tests | **208 passed** across 13 suites |
| Worker/PWA tests | **92 passed** across 4 suites with a clean dependency install |
| Extension and Worker typechecks | **Passed** |
| Extension build and required asset checks | **Passed** |

These recorded results come from local tests. Live acceptance covers Chrome scheduling, the website state transition, and actual phone receipt. [Release checklist](PRODUCTION-CHECKLIST.md)

Coverage includes verification on attempts 1/3/10, failure after ten attempts, single-click and concurrent-alarm protection, notification independence, date validation, Holiday/Leave guards, token lifecycle, pairing, API security, and PWA reconnect.

## Quick start

Build the extension locally, load it in Chrome, and stay signed in to your attendance dashboard. Phone pairing is optional for attendance scheduling.

### Prerequisites

- Chrome with extension Developer mode available.
- Node.js and npm compatible with both lockfiles. The verification below used Node.js 26.7.0 and npm 11.19.0.
- An authorized attendance account and an authenticated Chrome session.
- For phone alerts: a supported browser/PWA with Web Push and notification permission.
- For backend administration: access to the appropriate Cloudflare account and existing secrets.

### Install and build

```sh
git clone https://github.com/Sushantku1099/Attendance-Assistant.git
cd Attendance-Assistant
npm ci
npm test -- --runInBand
npm run typecheck
cp attendance.example.json attendance.local.json
```

Set `dashboardUrl` in `attendance.local.json` to the full HTTPS URL of your attendance dashboard, then run `npm run build`. Builds require the local file. The build derives Chrome's host permissions, content-script matches, and dashboard navigation from that URL. Keep `attendance.local.json` and `dist/` local, since the installed extension needs the configured URL to run.

### Load into Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select the repository's **dist** directory.
4. Open your organization's attendance dashboard in the same Chrome profile and log in normally.
5. Open the extension popup, set the Punch In and Punch Out times, and choose **Save Schedule**.
6. Enable **Automation** after confirming the times.

Automation defaults to **OFF**. Default times are **11:30** and **20:00**; configure your own schedule before enabling it.

After rebuilding, reload the extension and refresh the attendance dashboard to load the updated content script. Building alone does not update an already-running extension.

## Scheduling and attendance safety

### Website date is authoritative

The detector combines website evidence:

```text
Today — Sunday, September 27
+ September 2026
= 2026-09-27
```

Missing or malformed headings, month mismatches, and impossible dates stop execution. System time selects the configured schedule minute and timestamps diagnostics; it does not supply the attendance date.

### Holiday and Leave rules

The scheduler and popup use the same canonical date/status result:

1. Validate the website-derived date.
2. Inspect the Today heading's immediate container for a visible Holiday badge.
3. Recognize explicit Holiday text or status classes such as `bg-status-holiday`, `text-status-holiday`, and `border-status-holiday`, including opacity suffixes.
4. Read the exact calendar-date cell as the secondary source.
5. Prefer explicit Today-header Holiday evidence over the cell result.

This handles selected/current-day cells that omit the word Holiday. **Saturday or Sunday alone never implies Holiday.**

An explicit Today Holiday badge takes precedence; otherwise existing cell-based Holiday/Leave evaluation applies. Holiday and Leave guards stop execution before an action lock or click.

### Exactly one click, followed by verification

Both actions call the same `verifyActionTransition()` function:

| Requested action | Required post-action state |
| --- | --- |
| `PUNCH_IN` | `PUNCH_OUT_AVAILABLE` |
| `PUNCH_OUT` | `PUNCH_IN_AVAILABLE` |

These are the explicit states recognized by the current DOM detector. Verification also requires an unchanged website date and a working-day status.

- Read immediately after a successful action response.
- Poll at one-second intervals with bounded reads and at most **10 attempts**.
- Never click again, dispatch another `PERFORM_ACTION`, or acquire another lock during verification.
- Reject missing, disabled, loading, or unknown states as evidence of success.
- On verified success, mark the lock `SUCCESS` and send the matching success notification.
- On exhausted verification, report `ACTION_FAILED` and retain the uncertain `PENDING` lock.

Do not blindly delete a pending lock. Inspect the actual website record first: a remote action can succeed even when local verification cannot confirm it.

### Timing and lifecycle

The alarm listener is registered synchronously, and existing alarms are preserved. Concurrent scheduler cycles are serialized. Critical settings and action locks survive service-worker restarts in local storage.

Chrome and the computer must be running and awake during the configured minute. **There is no late catch-up execution.** An observed missed window can produce `MISSED_SCHEDULE_WINDOW`; dashboard preparation crossing the action minute does not justify a late punch.

### Login and session

**The extension does not store or automate website passwords. It reuses the authenticated Chrome session.**

It does not extract passwords, manipulate cookies, bypass CAPTCHA/MFA, use React internals, or call private attendance APIs. A login page produces `LOGIN_REQUIRED`; log in manually and a subsequent cycle can recover.

Opening the popup, refreshing, reading state, or preparing the dashboard does not itself dispatch an attendance action. Independently scheduled alarms remain active when automation is enabled.

## Phone notifications

### Pair once

1. Open the [Phone PWA](https://attendance-notifier-pwa.sushant1892004.workers.dev) over HTTPS.
2. Install it if required by your browser and enable notifications.
3. Generate a six-digit pairing code.
4. Open extension **Options**, enter the code, and choose **Link Phone**.
5. Wait for server validation before treating the connection as Connected.

Codes expire after **five minutes**, are single-use, and are replaced by a newly generated code. One active extension token is supported per device.

### Recovery and unlinking

| Situation | Behavior |
| --- | --- |
| Fresh phone subscription needed | Reconnect unsubscribes the old subscription, fetches the current public VAPID key, and registers a fresh subscription |
| Reconnect completed | Generate a new pairing code and relink |
| Existing token receives 401/403 | Remove stale local credentials and require relinking |
| Temporary network failure | Retain existing credentials and show an error |
| Push provider returns 404/410 | Disable the expired subscription and revoke the link |
| Unlink | Revoke server-side before removing the local credential |
| Offline unlink | Pause sends and retain the credential only to retry revocation |

Do not regenerate VAPID keys to repair a stale subscription. The PWA fetches the current public key from `GET /api/v1/config`; private credentials remain on the Worker.

Notifications are automatic. The phone is a receiver and has no ordinary send-test workflow. Extension Options contains a separate notification diagnostic.

**HTTP 200 does not prove phone display.** Confirm actual receipt during release testing. Notification retries are bounded, and server-side event deduplication limits repeat delivery.

<details>
<summary>Feature matrix, repository map, and development commands</summary>

## Features at a glance

| Feature | Behavior |
| --- | --- |
| Scheduled Punch In / Punch Out | Uses your configured local action times |
| Website-derived date | Combines the Today heading with the calendar month/year |
| Holiday and Leave protection | Reads the current-day badge and exact calendar-date cell |
| Dashboard preparation | Reuses an attendance tab or opens an inactive dashboard |
| Login awareness | Reuses your Chrome session and reports when manual login is needed |
| Persistent duplicate locks | Prevents another action after a pending or successful attempt |
| Bounded verification | One shared read-only loop for both actions, up to ten attempts |
| Desktop and phone alerts | Reports meaningful outcomes without blocking attendance success |
| Safe dry run | Checks the decision pipeline without clicking or changing real action locks |
| Secure pairing | Short-lived, single-use codes and revocable extension tokens |
| Recovery | Handles stale credentials, expired subscriptions, and transient failures |

## Repository map

```text
Attendance-Assistant/
├── src/
│   ├── background/          # Scheduler, dashboard preparation, notifications
│   ├── content/             # DOM/date/status detection and guarded UI actions
│   ├── shared/              # Types, storage, logging, push client
│   ├── popup/               # Schedule and status UI
│   └── options/             # Phone pairing and diagnostics
├── test/                    # Extension behavior and regression tests
├── attendance-notifier/
│   ├── worker/
│   │   ├── src/             # API, lifecycle coordination, Web Push crypto
│   │   ├── test/            # API, runtime, crypto, and PWA tests
│   │   └── wrangler.toml    # API Worker deployment config
│   ├── pwa/                 # Phone app and push service worker
│   ├── wrangler.pwa.jsonc   # Separate PWA deployment config
│   └── PRODUCTION.md        # Backend release and recovery runbook
├── attendance.example.json # Placeholder for local dashboard configuration
├── manifest.json           # Template for dist/manifest.json
├── build.js
├── dist/                    # Generated unpacked extension
└── PRODUCTION-CHECKLIST.md
```

## Development and validation

Run from the repository root:

```sh
npm test -- --runInBand
npm run typecheck
npm run build
```

Run Worker tests, including PWA regression cases:

```sh
cd attendance-notifier/worker
npm ci
npm test
npx tsc --noEmit
```

The build cleans `dist`, bundles current source with esbuild, copies static assets, and validates required references. Development builds include source maps; include them in release secret reviews.

</details>

## Diagnostics

On `chrome://extensions`, find Attendance Assistant and open its **service worker** inspector. In the DevTools console, run:

```js
await globalThis.testSchedulerAction()
```

From an extension-page console, such as Options:

```js
await chrome.runtime.sendMessage({
  type: "TEST_SCHEDULER_ACTION"
})

await chrome.runtime.sendMessage({
  type: "DEBUG_ALARM_STATUS"
})
```

The dry run uses the same dashboard preparation and safety checks, evaluates configured times, and inspects real locks. It never changes those locks, clicks, or sends attendance notifications. It may open, navigate, or reload the dashboard for readiness. **It does not pause independently scheduled real alarms.**

The alarm-status message returns the `check-attendance` alarm without executing attendance.

| Stage | Useful log events |
| --- | --- |
| Lifecycle | `SW_START`, `ALARM_LISTENER_REGISTERED`, `ALARM_SETUP`, `ALARM_FIRED` |
| Dashboard | `DASHBOARD_PREPARING`, `DASHBOARD_READY`, `LOGIN_REQUIRED` |
| Day status | `DATE_DERIVED`, `TODAY_HEADER_STATUS`, `CALENDAR_CELL_STATUS`, `FINAL_DAY_STATUS` |
| Verification | `EXEC_VERIFY_START`, `EXEC_VERIFY_ATTEMPT`, `EXEC_VERIFY_RESULT` |
| Completion | `SCHEDULER_ALARM_NO_ACTION`, `SCHEDULER_COMPLETE` |

DOM detection logs appear in the attendance page's content-script context; scheduler logs appear in service-worker DevTools.

```json
{
  "event": "FINAL_DAY_STATUS",
  "date": "2026-09-27",
  "status": "HOLIDAY",
  "source": "today_header_badge"
}
```

## Troubleshooting

| Symptom | Check or recovery |
| --- | --- |
| Holiday badge exists but popup shows WORKING DAY | Reload the rebuilt extension, refresh the dashboard, and inspect header/final day-status logs |
| Alarm exists but expected logs are absent | Verify the loaded dist path and inspect the extension service worker |
| `SCHEDULER_ALARM_NO_ACTION` | Compare configured times with the local schedule minute; this is normal between actions |
| `LOGIN_REQUIRED` | Log in manually in the same Chrome profile |
| `DASHBOARD_UNAVAILABLE` | Check page loading and content-script readiness; refresh the authenticated dashboard |
| `UNKNOWN_DATE` | Check the Today heading and visible calendar month/year |
| Website recorded attendance but extension reported failure | Inspect verification attempts and the website record; do not clear locks or repeat the click blindly |
| Phone requires authentication | Relink with a fresh pairing code |
| VAPID subscription mismatch | Reconnect the phone using current public configuration, then pair again |
| Worker tests fail to load the native `workerd` executable | Run `npm ci` from `attendance-notifier/worker` on the current machine, then rerun `npm test` |
| Worker accepted push but phone showed nothing | Check permission and delivery conditions; confirm actual receipt |
| Scheduled minute was missed | Inspect `MISSED_SCHEDULE_WINDOW`; there is intentionally no late catch-up |

## Security model

- Website passwords and session cookies are not stored.
- Extension credentials use `chrome.storage.local`, restricted to trusted extension contexts.
- Server tokens are cryptographically random, hashed, revocable, single-active per device, and expire after 90 days.
- Sensitive API operations require authorization; CORS restrictions do not replace authentication.
- Payload validation, rate limits, bounded event deduplication, and ambiguous-delivery handling protect the notification API.
- Public configuration exposes the public VAPID key only.
- Never log tokens, Authorization headers, push subscription key material, passwords, or server secrets.
- The PWA device ownership credential is sensitive even though it is separate from the extension token.

For self-hosting, configure your own deployment names, KV namespace, Durable Object bindings, PWA origin, and exact extension origin. Update the backend URL in the extension options, PushClient, PWA, and manifest host permissions before building your copy. [Options](src/options/options.ts) · [PushClient](src/shared/push-client.ts) · [PWA](attendance-notifier/pwa/app.js) · [Manifest](manifest.json)

### API surface

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/v1/health` | Public health check |
| GET | `/api/v1/config` | Public VAPID configuration |
| POST | `/api/v1/device/claim` | Establish device ownership |
| POST | `/api/v1/register` | Register or replace an authorized subscription |
| POST | `/api/v1/pair` | Create a bounded pairing code |
| POST | `/api/v1/link` | Exchange a valid code for an extension link |
| POST | `/api/v1/unlink` | Revoke an authorized link |
| GET | `/api/v1/status` | Validate extension connection state |
| GET | `/api/v1/status/:deviceId` | Read authorized device status |
| POST | `/api/v1/notify` | Accept an authenticated notification event |

See [Worker source](attendance-notifier/worker/src/index.ts) for exact validation and authorization contracts.

## Storage reference

<details>
<summary>Browser and phone storage keys</summary>

Extension entries use `chrome.storage.local`; PWA identity and ownership entries use its origin-local storage.

| Key | Type / owner | Purpose and lifecycle | Sensitive / cleanup |
|---|---|---|---|
| settings | AppSettings / popup | Automation and configured times; persistent | Personal settings; reset explicitly |
| logs | LogEntry[] / Logger | Latest 200 action records | Attendance metadata; oldest trimmed |
| YYYY-MM-DD:PUNCH_IN or PUNCH_OUT | PENDING or SUCCESS / scheduler | Durable duplicate protection | Attendance metadata; retained; no blind deletion of uncertain locks |
| desktop:eventId | epoch / NotificationService | Desktop dedup across restart | No credential; retained (manual historical cleanup) |
| desktop:phone-auth-required | epoch / PushClient | One-hour auth-warning throttle | Replaced on alert |
| extensionToken | string / Options, PushClient | Bearer credential | **Sensitive**; remove on invalid auth/expiry/confirmed unlink/failed link validation |
| linkedDeviceId | string / Options, PushClient | Server-confirmed destination | Identifier; removed with token |
| phoneUnlinkPending | boolean / Options | Pause sends while revocation retries | Not secret; cleared after confirmed unlink/relink |
| lastStatusCheck | epoch / PushClient | Last confirmed status | Overwritten; removed on invalid auth; never used to infer offline validity |
| phoneConnectionState | string / PushClient | Last validation state | Overwritten; live UI revalidates |
| lastPhoneNotification | safe result / PushClient | Separate notification outcome | Event metadata, no token; replaced |
| dashboardStatus | status/reason/epoch / Dashboard | Last preparation stage | No URL or credentials; replaced |
| schedulerLastCheck | epoch/schedule / Scheduler | Observed scheduling continuity | Settings metadata; replaced each cycle |
| lastSchedulerDiagnostic | event/action/reason/epoch / Scheduler | Last observed missed window | Replaced |
| PWA deviceId | UUID / PWA | Persistent phone identity | Identifier; clearing requires re-registration |
| PWA deviceCredential | random string / PWA | Device management ownership | **Sensitive**; never log; clearing storage may require a new device identity |

Local per-day duplicate and desktop keys are intentionally retained and currently have no automatic pruning; storage growth is a known limitation. Server dedup/rate/pair/token records use bounded TTLs. Unused legacy plaintext token indexes need administrative cleanup after the migration deadline; never export or log them.

</details>

## Result reference

| Result | Meaning |
| --- | --- |
| `SUCCESS` | Expected DOM transition verified |
| `SKIPPED_HOLIDAY` / `SKIPPED_LEAVE` | Website day status prevented attendance |
| `SKIPPED_ALREADY_DONE` | Applicable action already completed |
| `UNKNOWN_DATE` / `UNKNOWN_STATE` | Insufficient evidence for safe execution |
| `WEBSITE_UNAVAILABLE` / `DASHBOARD_UNAVAILABLE` | Tab or dashboard readiness failed |
| `LOGIN_REQUIRED` | Manual authentication needed |
| `MISSED_SCHEDULE_WINDOW` | An observed action window was missed |
| `ACTION_FAILED` | Action or verification failed |
| `PHONE_NOTIFICATION_FAILED` | Notification failure, separate from attendance |
| `AUTH_REQUIRED` / `PUSH_EXPIRED` | Phone link or subscription needs recovery |

## Deployment and release

Worker and PWA deployments are **separate manual operations**. Run them only for an intended, reviewed release.

From the repository root, deploy the API Worker:

```sh
cd attendance-notifier/worker
npx wrangler deploy --config wrangler.toml
```

Separately, starting from the repository root, deploy the PWA:

```sh
cd attendance-notifier
./worker/node_modules/.bin/wrangler deploy --config wrangler.pwa.jsonc
```

Check that the API target is `attendance-notifier` and the PWA target is `attendance-notifier-pwa`. Use explicit config paths and preserve existing Worker secrets. The API config requires `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, and `APP_AUTH_TOKEN`. Keep values in Cloudflare secret storage. The local example contains placeholders. [API config](attendance-notifier/worker/wrangler.toml) · [PWA config](attendance-notifier/wrangler.pwa.jsonc) · [Env example](attendance-notifier/worker/.env.example)

After an authorized deployment, check [Worker health](https://attendance-notifier.sushant1892004.workers.dev/api/v1/health), public configuration, and the PWA. Then confirm actual extension-to-phone delivery.

Review the [production runbook](attendance-notifier/PRODUCTION.md) before rollback. Durable Object migrations and token migration state make a blind rollback to older code unsafe.

### Manual release acceptance

- Reload the candidate and confirm alarm dispatch.
- Verify dashboard reuse, creation, readiness, and manual login recovery.
- Run dry-run checks outside the configured action minute.
- Confirm restart/sleep behavior and persistent settings/locks.
- Confirm desktop display and actual phone receipt.
- Verify an intended, authorized scheduled action produces one click, a verified transition, and no duplicate notification.

## Known limitations

- Chrome/OS scheduling and website availability cannot guarantee execution during the configured minute.
- No late catch-up occurs after a missed schedule window.
- Website markup changes can require detector updates; unknown states stop execution.
- A remote action can succeed while local verification fails; uncertain locks need manual review.
- Historical local action/desktop keys currently have no automatic pruning.
- Legacy token-index cleanup requires administrative care after the configured migration deadline.
- Push display depends on the phone, browser, permission, network, and provider.
- This project does not correct historical attendance or payroll records.

## Contributing

1. Build and run the extension and Worker checks for the area you change.
2. For dashboard parsing changes, use sanitized DOM fixtures and exercise the normal scheduler dry run. Keep real credentials and private attendance records out of commits and issue reports.
3. Include the scenario, expected behavior, and test results when proposing a change.

## Further reading

- [Production acceptance checklist](PRODUCTION-CHECKLIST.md)
- [Notification subsystem](attendance-notifier/README.md)
- [Backend production runbook](attendance-notifier/PRODUCTION.md)
- [Notification validation notes](attendance-notifier/VALIDATION.md)
- [Alarm diagnostic history](ALARM-DIAGNOSTICS.md)
- [Stand-alone project logo](docs/showcase/logo.png)

The alarm history includes earlier implementation notes. The current shared dashboard-preparation behavior described here supersedes its older existing-tab-only diagnostic behavior.
