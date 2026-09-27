<div align="center">

# Attendance Assistant

### Scheduled attendance. Verified on the website. Delivered to your phone.

A Chrome extension for Sushant-OS with website-derived safety checks, persistent duplicate protection, and independent desktop and phone notifications.

**Chrome Manifest V3 · TypeScript · Cloudflare Workers · Web Push · Phone PWA**

[Get started](#quick-start) · [Architecture](#architecture) · [Phone setup](#phone-notifications) · [Diagnostics](#diagnostics) · [Release checklist](PRODUCTION-CHECKLIST.md)

</div>

---

## What is Attendance Assistant?

Attendance Assistant coordinates scheduled Punch In and Punch Out through the **normal visible Sushant-OS interface**. Before an action, it prepares the dashboard, derives the date from the website, checks Holiday and Leave status, and validates attendance state.

A click is only an attempt. Success requires a verified change in the website's DOM state.

**Attendance execution and notification delivery are separate concerns.** A failed phone notification never turns a verified attendance action into a failure.

> **Release status:** Automated checks pass, but the latest local build still requires live acceptance. Earlier phone delivery was manually confirmed; that does not establish delivery for every subsequent build. Review the [production checklist](PRODUCTION-CHECKLIST.md) before release.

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

## Architecture

```mermaid
flowchart TD
    Alarm["Chrome alarm"] --> Dashboard["Prepare dashboard / detect login"]
    Dashboard --> Date["Derive website date"]
    Date --> Guard["Check Holiday, Leave and attendance state"]
    Guard --> Schedule["Evaluate configured schedule"]
    Schedule --> Lock["Check and acquire persistent lock"]
    Lock --> Click["Click visible button once"]
    Click --> Verify["Read-only DOM verification"]
    Verify --> Result["Record attendance result"]
    Result --> Desktop["Desktop notification"]
    Result --> Client["PushClient"]
    Client --> Worker["Authenticated Cloudflare Worker"]
    Worker --> Push["Web Push service"]
    Push --> Phone["Phone PWA service worker"]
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

## Quick start

### Prerequisites

- Chrome with extension Developer mode available.
- Node.js and npm compatible with the dependencies in the lockfiles.
- An authorized Sushant-OS account and an authenticated Chrome session.
- For phone alerts: a supported browser/PWA with Web Push and notification permission.
- For backend administration: access to the appropriate Cloudflare account and existing secrets.

### Install and build

```sh
git clone https://github.com/Sushantku1099/Attendance-Assistant.git
cd Attendance-Assistant
npm ci
npm test -- --runInBand
npm run typecheck
npm run build
```

### Load into Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select the repository's **dist** directory.
4. Open the [Sushant-OS dashboard](https://attendance.example.com/dashboard) and log in normally.
5. Open the extension popup and review the Punch In / Punch Out schedule.
6. Enable automation after confirming the times.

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
├── manifest.json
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

### Latest recorded results

| Check | Recorded result |
| --- | --- |
| Extension tests after Today-header fix | **208 passed / 0 failed** |
| Worker/PWA tests, most recent backend run | **92 passed / 0 failed** |
| Extension typecheck | **PASS** |
| Extension build | **PASS** |
| Generated manifest and referenced assets | **PASS** |

These are recorded implementation results, not live CI badges. The Worker/PWA suite was run before the extension-only Holiday fix. Re-run checks before release.

Coverage includes verification on attempts 1/3/10, failure after ten attempts, single-click and concurrent-alarm protection, notification independence, date validation, Holiday/Leave guards, token lifecycle, pairing, API security, and PWA reconnect.

## Diagnostics

In extension service-worker DevTools:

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

For self-hosting, configure your own deployment names, KV namespace, Durable Object bindings, PWA origin, and exact extension origin. Do not assume the checked-in production resources belong to your Cloudflare account.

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

Use explicit config paths, verify deployment names, and preserve existing secrets. Never deploy PWA assets over the API Worker or regenerate working VAPID keys as routine maintenance.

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

## Further reading

- [Production acceptance checklist](PRODUCTION-CHECKLIST.md)
- [Notification subsystem](attendance-notifier/README.md)
- [Backend production runbook](attendance-notifier/PRODUCTION.md)
- [Notification validation notes](attendance-notifier/VALIDATION.md)
- [Alarm diagnostic history](ALARM-DIAGNOSTICS.md)

The alarm history includes earlier implementation notes. The current shared dashboard-preparation behavior described here supersedes its older existing-tab-only diagnostic behavior.
