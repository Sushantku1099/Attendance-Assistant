# Alarm lifecycle diagnostics

## Finding (September 26, 2026)

Before this build, `dist/service-worker.js` contained the old alarm callback, with only `Scheduler.onAlarm(alarm).catch(() => {})`. It had no ALARM_FIRED, SW_START or listener-registration trace. Its scheduler returned silently for nonmatching times. The TypeScript entry point already contained newer traces, but those were absent from the executable bundle.

This explains the reported missing console output if Chrome was loading that dist directory. The actual loaded directory/version has not been inspected. We have not established a Chrome alarm dispatch failure, and cannot infer worker termination caused one merely from absent logs. Normal worker suspension is expected; Chrome events wake the worker. Chrome alarms may be delayed and do not wake a sleeping computer. References: [event registration](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/events), [alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms).

There is one alarm listener in runtime source, registered synchronously at module scope, and one in the built service worker. All creation, clearing, filtering and diagnostic reads use `check-attendance`. Existing alarms are preserved; the regular onAlarm path does not recreate them. Setup occurs at worker initialization, installation, startup and schedule changes. Disabled automation clears only its own alarm. Alarm creation is now awaited so an API rejection is reported instead of producing a misleading creation message.

All listeners register before fallible startup tasks. Those tasks now report fixed error categories, including synchronous failures, without printing exception messages. Attendance time windows, website-derived attendance date, safety checks, clicks, locks, retry counts and notification routing are unchanged. No Worker/PWA/authentication files were changed or deployed for this task.

## Expected console output

After loading the rebuilt extension, inspect its current service worker console with Info messages enabled and no text filter. Look for:

```text
{"event":"SW_START",...}
{"event":"ALARM_LISTENER_REGISTERED","traceVersion":"alarm-trace-v1",...}
{"event":"ALARM_SETUP","decision":"existing_preserved",...}
```

If the alarm was missing, the final line is instead:

```text
[Attendance Assistant] Scheduled 1-minute check alarm.
```

When Chrome delivers an alarm, the first callback statement logs:

```text
[Attendance Assistant] ALARM_FIRED {"event":"ALARM_FIRED","name":"check-attendance","epoch":...,"ts":"...","scheduledTime":...,"periodInMinutes":1}
{"event":"SCHEDULER_ALARM_RECEIVED",...}
{"event":"SCHEDULER_TIME_CHECK",...,"actionDecision":"NO_ACTION"}
{"event":"SCHEDULER_ALARM_NO_ACTION","reason":"time_not_matched"}
{"event":"SCHEDULER_COMPLETE",...}
```

A legitimately scheduled action adds SCHEDULER_ACTION_STARTED → EXEC_TAB_FIND/FOUND → EXEC_STATE_REQUEST/RECEIVED → EXEC_DATE_VALIDATION_STARTED → lock/skip/state checks → EXEC_ACTION_CLICK/RESULT → EXEC_VERIFY_START/RESULT → attendance_notify → SCHEDULER_ACTION_COMPLETE → SCHEDULER_COMPLETE. These traces describe progress; ACTION_COMPLETE and notification dispatch completed do not themselves prove attendance success or phone receipt. Use the verified attendance result and separate notification result.

Disabled automation logs SCHEDULER_ALARM_SKIPPED. Unrelated alarms log SCHEDULER_ALARM_IGNORED and perform no attendance. Startup/dispatch failures log SW_TASK_ERROR with an operation such as setup_alarms or alarm_dispatch, never raw error text.

## Read-only status check

From the extension **Options page's** DevTools console (not a website console), run:

```js
chrome.runtime.sendMessage({type: 'DEBUG_ALARM_STATUS'}).then(console.log)
```

This returns `{alarm, ts}` or a generic read error, without invoking scheduler setup, opening a tab, clicking attendance, or sending a notification. Untrusted/content-script senders are rejected.

If the startup trace version is missing after reload, inspect the unpacked extension's loaded path and service worker errors: the intended build is not confirmed running. If registration is logged but ALARM_FIRED remains absent, check the current worker console/filter, device sleep and updated scheduledTime; collect that evidence before attributing the issue to Chrome. Do not manually invoke Scheduler.onAlarm for a diagnostic—it could perform real attendance at a matched time.

## Validation

128 tests across 10 suites pass, including actual entry-point callback registration, first-log-before-dispatch, synchronous/asynchronous error redaction, lifecycle callbacks without duplicate listeners, the real diagnostic message handler, safe rejection of untrusted senders and existing attendance regressions. `npm run build` passes. An additional `npx tsc --noEmit` reports two existing errors in `src/options/options.ts` at lines 91 and 97; authentication/UI changes are outside this task and were not modified.

The build is local only. No extension reload, live attendance action or Cloudflare deployment was performed during this task.


## Temporary scheduler dry run

No deployment or live attendance test was performed. The real schedule remains unchanged. The dry run shares `scheduledDecision` and `executeAction` pre-checks with the alarm. It reads only an already-open dashboard through GET_STATE, respects real PENDING/SUCCESS locks, and acquires/releases a separate in-memory diagnostic lock immediately before returning ACTION_READY. It never writes real locks, changes settings, opens/navigates tabs, sends PERFORM_ACTION, clicks DOM controls, verifies a real action or sends notifications. A missing dashboard returns WEBSITE_UNAVAILABLE.

After manually reloading the local build, run in the **service-worker DevTools console**:

```js
await globalThis.testSchedulerAction()
```

The requested message is supported from the extension **Options page console**:

```js
await chrome.runtime.sendMessage({type: 'TEST_SCHEDULER_ACTION'})
```

Chrome runtime messages exclude the sender context; a service worker cannot use runtime.sendMessage to invoke its own handler. The direct console helper calls the same dry-run method and takes no overrides. No user-supplied action/time/dryRun:false value can make this diagnostic execute attendance.

At a matching configured action minute, with a working-day website state and no duplicate lock, an example response is:

```json
{"success":true,"result":{"event":"SCHEDULER_DRY_RUN_ACTION_READY","action":"PUNCH_IN","date":"2026-09-26","reason":"diagnostic_only","dryRun":true}}
```

The date comes from the website, not the diagnostic clock. Outside the configured minute, the result is SCHEDULER_ALARM_NO_ACTION / time_not_matched, with no forced action. Disabled automation remains disabled. Existing holiday, leave, completed/pending and invalid-state guards report their decisions in the matched-time pipeline. The ordinary alarm remains enabled and unchanged; a dry run does not pause or suppress an independently scheduled real alarm.

Dry-run validation: 147 tests passed across 11 suites; build passed. New tests cover both action types, website date differing from local date, holiday/leave/duplicate/unknown guards, no DOM click or PERFORM_ACTION, no persistent state writes or notifications, repeated dry runs, and actual message-handler routing.
