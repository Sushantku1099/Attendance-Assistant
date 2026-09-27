# Release candidate checklist — September 26, 2026

No automatic deployment. Checked items indicate automated evidence; live acceptance remains explicitly separate. **Not yet production accepted.**

- [x] Build — current source bundled and manifest references checked
- [x] Extension tests — 165 passed / 0 failed
- [x] Worker tests — 92 passed / 0 failed (includes 20 PWA cases)
- [x] PWA validation — automated reconnect/push/click/cache tests
- [ ] Alarm validation — prior build manually confirmed; reload candidate and observe
- [ ] Dashboard validation — automated PASS; live candidate UNVERIFIED
- [ ] Login detection — automated PASS; real expired-session recovery UNVERIFIED
- [x] Holiday detection — DOM regression tests
- [x] Leave detection — DOM regression tests
- [ ] Punch In — automated PASS; candidate live UNVERIFIED
- [ ] Punch Out — automated PASS; candidate live UNVERIFIED
- [x] Duplicate protection — persistent lock and concurrent alarm tests
- [x] Action verification — same-date transition/timeout tests
- [ ] Desktop notification — local icon/path tests PASS; candidate display UNVERIFIED
- [ ] Phone notification — prior receipt user-confirmed; candidate end-to-end UNVERIFIED
- [x] Token lifecycle — validation/revocation/rollback/network behavior tests
- [x] Push expiration — provider 404/410 lifecycle tests
- [x] CORS — automated origin tests; live untrusted origin HTTP 403
- [x] API auth — automated tests; live unauthenticated status/notify HTTP 401
- [x] Idempotency — concurrency/restart/runtime tests
- [x] Secret audit — static source/build/map scan: no embedded secret candidates; no server-secret identifiers in extension
- [x] Manifest audit — source matches dist and all referenced files exist
- [x] Release artifact audit — clean build, all source-map contents match current source
- [x] Documentation — architecture/session/storage/errors/diagnostics/release limitations

## Exact manual acceptance before release

1. Review this candidate; do not deploy until explicitly authorized. Reload the unpacked extension from the correct dist path. Observe ALARM_LISTENER_REGISTERED and ALARM_FIRED without changing the schedule.
2. Outside the configured punch minute, run `await globalThis.testSchedulerAction()` in worker DevTools. With an authenticated dashboard, expect a website date and time_not_matched (or a legitimate holiday/leave guard). Confirm no PERFORM_ACTION and unchanged real locks.
3. Close attendance tabs and rerun the dry run: exactly one inactive dashboard should open. Repeat with an existing other attendance page: reuse it. With a stale content script, verify at most one reload followed by ready or a bounded specific failure.
4. In a safe test profile/session, log out manually. Dry run must return LOGIN_REQUIRED and make no attendance click. Log in manually and rerun to verify recovery. Never submit credentials through the extension.
5. Restart the extension worker and Chrome outside action time. Confirm saved settings/token/duplicate locks and alarm recreation/preservation. Test sleep/wake crossing a configured time using a safe test environment: report a missed window, never silently catch up.
6. After any separately authorized backend release, validate Options reports Connected only after /status. Use its notification diagnostic and confirm one desktop alert plus actual phone receipt. Exercise unlink/relink and rejected old-token behavior with a disposable test device; do not revoke the user's live link merely to test.
7. Only at the user's next authorized real work action, observe website date/holiday/leave/state → one lock → one normal click → verified DOM transition → SUCCESS. Confirm desktop and phone notifications and no repeat click/notification. Do not fabricate a work record for testing.

Public endpoints checked read-only: health/config/PWA HTTP 200; config contains only public key. Public-key fingerprint unchanged: 65e7e54a2dd5c0007bd4f8ee3a33dc22b45a2e5b8d1383fbe1a34b72703ff5f1. Live endpoints are the deployed release, not this undeployed candidate.

## Files changed in this readiness pass

- `src/background/dashboard.ts` (new), `scheduler.ts`, `service-worker.ts`, `notification-service.ts`
- `src/content/page-observer.ts`, `content-script.ts`, `calendar-detector.ts`
- `src/shared/types.ts`, `push-client.ts`, `logger.ts`
- `src/options/options.ts`; `src/popup/popup.ts`, `popup.html`
- `attendance-notifier/worker/src/index.ts`
- `test/dashboard.test.ts` (new), `production-safety.test.ts`, `scheduler-dry-run.test.ts`, `integration.test.ts`, `push-client.test.ts`, `popup.test.ts`, `options-lifecycle.test.ts`, `scheduler-push.test.ts`
- `README.md`, `PRODUCTION-CHECKLIST.md` (new); regenerated `dist/` bundles/maps/assets

Final typechecks: extension PASS; Worker PASS. Security audit is a static review/scan, not an independent penetration test. Final notification pipeline: automated PASS, current-release live receipt UNVERIFIED. Dry run and dashboard preparation: automated PASS, current-release live browser checks UNVERIFIED.
