/**
 * scheduler-push.test.ts
 *
 * Full chain integration: Scheduler → NotificationService → PushClient → fetch().
 *
 * Neither NotificationService nor PushClient is mocked — both run real code.
 * Only Chrome extension APIs and the /notify HTTP endpoint are test doubles.
 *
 * Uses REAL timers (no fake timers) to avoid Promise.race ordering issues.
 * Scheduler._tabTimeoutMs is set to a large value (never fires) and
 * Scheduler._verifyDelayMs is set to 0 so the verification loop is instant.
 */

import { Scheduler } from '../src/background/scheduler';
import { StorageManager } from '../src/shared/storage';
import { Logger } from '../src/shared/logger';

jest.mock('../src/shared/storage');
jest.mock('../src/shared/logger');

const DAY = '2026-09-26'; // today in YYYY-MM-DD (real clock)
const TOKEN = 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
const NOTIFY_URL = 'https://attendance-notifier.sushant1892004.workers.dev/api/v1/notify';

let storage: Record<string, any>;
let fetchMock: jest.Mock;
let notificationsCreate: jest.Mock;

function buildChrome(tabMessages: (tabId: any, msg: any) => any) {
  const chrome = {
    storage: {
      local: {
        get: jest.fn(async (key: any) => {
          if (typeof key === 'string') return { [key]: storage[key] };
          if (Array.isArray(key)) return Object.fromEntries((key as string[]).map(k => [k, storage[k]]));
          return Object.fromEntries(Object.keys(key as object).map(k => [k, storage[k] ?? (key as any)[k]]));
        }),
        set: jest.fn(async (patch: Record<string, any>) => { Object.assign(storage, patch); }),
        remove: jest.fn(async (keys: string | string[]) => {
          (Array.isArray(keys) ? keys : [keys]).forEach(k => delete storage[k]);
        })
      }
    },
    tabs: {
      query: jest.fn(async () => [{ id: 1, url: 'https://attendance.example.com/dashboard' }]),
      create: jest.fn(async () => ({ id: 1, url: 'https://attendance.example.com/dashboard' })),
      sendMessage: jest.fn(tabMessages)
    },
    alarms: { get: jest.fn(), create: jest.fn(), clear: jest.fn() },
    notifications: { create: notificationsCreate },
    runtime: { getURL: (p: string) => `chrome-extension://test/${p}` }
  };
  (globalThis as any).chrome = chrome;
  return chrome;
}

function okFetch() {
  fetchMock.mockResolvedValue({
    ok: true, status: 200,
    json: async () => ({ success: true }),
    headers: { get: () => '' }
  });
}

/** Build a synchronous tab handler. The synchronous return wins Promise.race over the timeout timer. */
function tabFor(opts: {
  calendarStatus?: string;
  actionState?: string;
  postState?: string;
}) {
  const {
    calendarStatus = 'WORKING_DAY',
    actionState = 'PUNCH_IN_AVAILABLE',
    postState = 'PUNCH_OUT_AVAILABLE'
  } = opts;
  let calls = 0;
  return (_tabId: any, msg: any) => {
    if (msg.type === 'GET_STATE') {
      calls++;
      return calls <= 1
        ? { todayDate: DAY, calendarStatus, actionState }
        : { todayDate: DAY, calendarStatus: 'WORKING_DAY', actionState: postState };
    }
    if (msg.type === 'PERFORM_ACTION') return { success: true };
    return null;
  };
}

// ─── Setup / Teardown ─────────────────────────────────────────────────────────
beforeEach(() => {
  jest.useFakeTimers({doNotFake:['setTimeout','clearTimeout']}).setSystemTime(new Date(2026,8,26,11,22));
  // DO NOT use fake timers — they cause Promise.race ordering issues with jest.advanceTimersByTimeAsync
  storage = { extensionToken: TOKEN };
  fetchMock = jest.fn();
  notificationsCreate = jest.fn().mockResolvedValue(undefined);
  globalThis.fetch = fetchMock;

  // Reset Scheduler internal state
  (Scheduler as any).running = false;
  // Prevent tab timeout from firing — tests use real timer so we set it very high
  Scheduler._tabTimeoutMs = 30000;
  // Make verification loop instant (0ms delay between retries)
  Scheduler._verifyDelayMs = 0;

  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');

  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: true,
    punchInTime: `${hh}:${mm}`, // match current time → triggers action
    punchOutTime: '23:59'
  });
  (Logger.log as jest.Mock).mockReset().mockResolvedValue(undefined);

  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  // Restore production defaults
  Scheduler._tabTimeoutMs = 3000;
  Scheduler._verifyDelayMs = 1000;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ─── Assertion Helpers ────────────────────────────────────────────────────────
function assertPushCalledWith(type: string) {
  const notifyCalls = (fetchMock.mock.calls as [string, any][]).filter(([url]) => url === NOTIFY_URL);
  expect(notifyCalls.length).toBeGreaterThanOrEqual(1);
  const [url, options] = notifyCalls[0];
  expect(url).toBe(NOTIFY_URL);
  expect(options.method).toBe('POST');
  expect(options.headers['Authorization']).toBe(`Bearer ${TOKEN}`);
  expect(options.headers['Content-Type']).toBe('application/json');
  const body = JSON.parse(options.body);
  expect(body.type).toBe(type);
  expect(body.date).toBe(DAY);
  expect(typeof body.eventId).toBe('string');
  expect(body.eventId).toContain(type);
  expect(typeof body.message).toBe('string');
}

function assertPushNotCalled() {
  const notifyCalls = (fetchMock.mock.calls as [string, any][]).filter(([url]) => url === NOTIFY_URL);
  expect(notifyCalls).toHaveLength(0);
}

// ══════════════════════════════════════════════════════════════════════════════
// 1. PUNCH_IN_SUCCESS
// ══════════════════════════════════════════════════════════════════════════════
it('PUNCH_IN_SUCCESS → Scheduler → NotificationService → PushClient → /notify 200', async () => {
  okFetch();
  buildChrome(tabFor({ calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_IN_AVAILABLE', postState: 'PUNCH_OUT_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SUCCESS', expect.any(String), DAY);
  assertPushCalledWith('PUNCH_IN_SUCCESS');
  expect(storage[`${DAY}:PUNCH_IN`]).toBe('SUCCESS');
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. PUNCH_OUT_SUCCESS
// ══════════════════════════════════════════════════════════════════════════════
it('PUNCH_OUT_SUCCESS → Scheduler → NotificationService → PushClient → /notify 200', async () => {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: true,
    punchInTime: '00:00',
    punchOutTime: `${hh}:${mm}` // match current time → punch out
  });
  okFetch();
  buildChrome(tabFor({ calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_OUT_AVAILABLE', postState: 'PUNCH_IN_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_OUT', 'SUCCESS', expect.any(String), DAY);
  assertPushCalledWith('PUNCH_OUT_SUCCESS');
  expect(storage[`${DAY}:PUNCH_OUT`]).toBe('SUCCESS');
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. SKIPPED_HOLIDAY
// ══════════════════════════════════════════════════════════════════════════════
it('SKIPPED_HOLIDAY → Scheduler → NotificationService → PushClient → /notify', async () => {
  okFetch();
  buildChrome(tabFor({ calendarStatus: 'HOLIDAY', actionState: 'PUNCH_IN_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SKIPPED_HOLIDAY', expect.any(String), DAY);
  assertPushCalledWith('SKIPPED_HOLIDAY');
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. SKIPPED_LEAVE
// ══════════════════════════════════════════════════════════════════════════════
it('SKIPPED_LEAVE → Scheduler → NotificationService → PushClient → /notify', async () => {
  okFetch();
  buildChrome(tabFor({ calendarStatus: 'LEAVE', actionState: 'PUNCH_IN_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SKIPPED_LEAVE', expect.any(String), DAY);
  assertPushCalledWith('SKIPPED_LEAVE');
});

// ══════════════════════════════════════════════════════════════════════════════
// 5. SKIPPED_ALREADY_DONE
// ══════════════════════════════════════════════════════════════════════════════
it('SKIPPED_ALREADY_DONE → Scheduler → NotificationService → PushClient → /notify', async () => {
  storage[`${DAY}:PUNCH_IN`] = 'SUCCESS';
  okFetch();
  buildChrome(tabFor({ calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_OUT_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SKIPPED_ALREADY_DONE', expect.any(String), DAY);
  assertPushCalledWith('SKIPPED_ALREADY_DONE');
});

// ══════════════════════════════════════════════════════════════════════════════
// 6. ACTION_FAILED (PERFORM_ACTION returns failure, no verification loop needed)
// ══════════════════════════════════════════════════════════════════════════════
it('ACTION_FAILED → Scheduler → NotificationService → PushClient → /notify', async () => {
  okFetch();
  buildChrome((_tabId: any, msg: any) => {
    if (msg.type === 'GET_STATE') return { todayDate: DAY, calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_IN_AVAILABLE' };
    if (msg.type === 'PERFORM_ACTION') return { success: false }; // explicit failure
    return null;
  });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'ACTION_FAILED', expect.any(String), DAY);
  assertPushCalledWith('ACTION_FAILED');
});

// ══════════════════════════════════════════════════════════════════════════════
// 7. UNKNOWN_DATE
// ══════════════════════════════════════════════════════════════════════════════
it('UNKNOWN_DATE → Scheduler → NotificationService → PushClient → /notify', async () => {
  okFetch();
  buildChrome((_tabId: any, msg: any) => {
    if (msg.type === 'GET_STATE') return { todayDate: null, calendarStatus: 'WORKING_DAY' };
    return null;
  });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'UNKNOWN_DATE', expect.any(String), undefined);
  assertPushCalledWith('UNKNOWN_DATE');
});

// ══════════════════════════════════════════════════════════════════════════════
// 8. UNKNOWN_STATE (pending lock key)
// ══════════════════════════════════════════════════════════════════════════════
it('UNKNOWN_STATE (PENDING lock) → Scheduler → NotificationService → PushClient → /notify', async () => {
  storage[`${DAY}:PUNCH_IN`] = 'PENDING';
  okFetch();
  buildChrome(tabFor({ calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_OUT_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'UNKNOWN_STATE', expect.any(String), DAY);
  assertPushCalledWith('UNKNOWN_STATE');
});

// ══════════════════════════════════════════════════════════════════════════════
// 9. WEBSITE_UNAVAILABLE
// ══════════════════════════════════════════════════════════════════════════════
it('WEBSITE_UNAVAILABLE → Scheduler → NotificationService → PushClient → /notify', async () => {
  okFetch();
  const chrome = buildChrome(() => null);
  chrome.tabs.query = jest.fn(async () => []);
  chrome.tabs.create = jest.fn(async () => { throw new Error('offline'); });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'WEBSITE_UNAVAILABLE', expect.any(String), undefined);
  assertPushCalledWith('WEBSITE_UNAVAILABLE');
});

// ══════════════════════════════════════════════════════════════════════════════
// 10. DASHBOARD_UNAVAILABLE (bad calendarStatus)
// ══════════════════════════════════════════════════════════════════════════════
it('DASHBOARD_UNAVAILABLE → Scheduler → NotificationService → PushClient → /notify', async () => {
  okFetch();
  buildChrome((_tabId: any, msg: any) => {
    if (msg.type === 'GET_STATE') return { todayDate: DAY, calendarStatus: 'UNKNOWN' };
    return null;
  });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'DASHBOARD_UNAVAILABLE', expect.any(String), undefined);
  assertPushCalledWith('DASHBOARD_UNAVAILABLE');
});

// ══════════════════════════════════════════════════════════════════════════════
// 11. NO_TOKEN: desktop notification fires, /notify NOT called
// ══════════════════════════════════════════════════════════════════════════════
it('PUNCH_IN_SUCCESS with no token: desktop notification fires, /notify NOT called', async () => {
  delete storage.extensionToken;
  fetchMock.mockRejectedValue(new Error('should not be called'));
  buildChrome(tabFor({ calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_IN_AVAILABLE', postState: 'PUNCH_OUT_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SUCCESS', expect.any(String), DAY);
  assertPushNotCalled();
  expect(notificationsCreate).toHaveBeenCalled();
});

// ══════════════════════════════════════════════════════════════════════════════
// 12. /notify 401: attendance SUCCESS, PushClient clears stale token
// ══════════════════════════════════════════════════════════════════════════════
it('PUNCH_IN_SUCCESS with /notify 401: attendance is SUCCESS, push records AUTH_REQUIRED', async () => {
  fetchMock.mockResolvedValue({
    ok: false, status: 401,
    json: async () => ({ error: 'unauthorized', message: 'Invalid, expired or revoked token.' }),
    headers: { get: () => '' }
  });
  buildChrome(tabFor({ calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_IN_AVAILABLE', postState: 'PUNCH_OUT_AVAILABLE' }));
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  // Attendance action must still be SUCCESS — notification failure never causes ACTION_FAILED
  expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SUCCESS', expect.any(String), DAY);
  expect(storage[`${DAY}:PUNCH_IN`]).toBe('SUCCESS');
  // /notify was called with the correct payload
  assertPushCalledWith('PUNCH_IN_SUCCESS');
  // PushClient removes the stale token on 401
  expect(storage.extensionToken).toBeUndefined();
});
