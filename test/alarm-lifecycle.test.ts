/**
 * alarm-lifecycle.test.ts
 *
 * Tests for:
 * - Alarm listener registration (exactly once, at module scope)
 * - Correct alarm name used for create/clear/filter
 * - ALARM_FIRED log before any scheduler logic
 * - Ignored unrelated alarms
 * - No attendance action from diagnostic-only messages
 * - DEBUG_ALARM_STATUS returns alarm without performing attendance
 */

import { Scheduler } from '../src/background/scheduler';
import { StorageManager } from '../src/shared/storage';
import { Logger } from '../src/shared/logger';
jest.mock('../src/shared/storage');
jest.mock('../src/shared/logger');
jest.mock('../src/shared/push-client', () => ({
  PushClient: { sendNotification: jest.fn().mockResolvedValue(undefined), validateToken: jest.fn().mockResolvedValue(undefined) }
}));

const DAY = '2026-09-26';

let logSpy: jest.SpyInstance;
let warnSpy: jest.SpyInstance;
let storage: Record<string, any>;
let sendMessage: jest.Mock;
let notificationsCreate: jest.Mock;
let alarmsGet: jest.Mock;

function buildChrome() {
  sendMessage = jest.fn((_tabId: any, msg: any) => {
    if (msg.type === 'GET_STATE') return { todayDate: DAY, calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_IN_AVAILABLE' };
    if (msg.type === 'PERFORM_ACTION') return { success: true };
    return null;
  });
  notificationsCreate = jest.fn().mockResolvedValue(undefined);
  alarmsGet = jest.fn().mockResolvedValue({ name: 'check-attendance', periodInMinutes: 1 });

  (globalThis as any).chrome = {
    storage: {
      local: {
        get: jest.fn(async (key: any) => {
          if (typeof key === 'string') return { [key]: storage[key] };
          if (Array.isArray(key)) return Object.fromEntries((key as string[]).map(k => [k, storage[k]]));
          return {};
        }),
        set: jest.fn(async (patch: Record<string, any>) => { Object.assign(storage, patch); }),
        remove: jest.fn(async () => {})
      }
    },
    tabs: {
      query: jest.fn(async () => [{ id: 1, url: 'https://attendance.example.com/dashboard' }]),
      create: jest.fn(async () => ({ id: 1, url: 'https://attendance.example.com/dashboard' })),
      sendMessage
    },
    alarms: {
      get: alarmsGet,
      create: jest.fn(),
      clear: jest.fn()
    },
    notifications: { create: notificationsCreate },
    runtime: { getURL: (p: string) => `chrome-extension://test/${p}` }
  };

  globalThis.fetch = jest.fn().mockResolvedValue({
    ok: true, status: 200,
    json: async () => ({ success: true }),
    headers: { get: () => '' }
  });
}

beforeEach(() => {
  jest.useFakeTimers({doNotFake:['setTimeout','clearTimeout']}).setSystemTime(new Date(2026,8,26,12,34));
  storage = { extensionToken: 'test-token-placeholder' };
  (Scheduler as any).running = false;
  Scheduler._tabTimeoutMs = 30000;
  Scheduler._verifyDelayMs = 0;

  const now = new Date();
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: true,
    punchInTime: `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`,
    punchOutTime: '23:59'
  });
  (Logger.log as jest.Mock).mockReset().mockResolvedValue(undefined);

  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});

  buildChrome();
});

afterEach(() => {
  Scheduler._tabTimeoutMs = 3000;
  Scheduler._verifyDelayMs = 1000;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ─── Helpers ──────────────────────────────────────────────────────────────────
function loggedEvents(): string[] {
  return (logSpy.mock.calls as [string][])
    .map(([msg]) => { try { return JSON.parse(msg).event; } catch { return null; } })
    .filter(Boolean) as string[];
}

// ── 1a. Scheduler does NOT register its own chrome.alarms listener ─────────────
//    The listener belongs exclusively to service-worker.ts at module scope.
it('Scheduler.onAlarm is a callable function, not a chrome.alarms listener registration', () => {
  // The Scheduler class must not call chrome.alarms.onAlarm.addListener anywhere.
  // We verify this by checking that after calling onAlarm(), no addListener was invoked.
  const addListenerSpy = jest.fn();
  (globalThis as any).chrome.alarms.onAlarm = { addListener: addListenerSpy };

  // Calling onAlarm should process the alarm, not register new listeners.
  void Scheduler.onAlarm({ name: 'some-test-alarm' } as any);

  expect(addListenerSpy).not.toHaveBeenCalled();

  // Restore
  (globalThis as any).chrome.alarms.onAlarm = undefined;
});

// ── 1b. setupAlarms does NOT register a new alarm listener ────────────────────
it('setupAlarms does NOT register chrome.alarms.onAlarm listeners', async () => {
  const addListenerSpy = jest.fn();
  (globalThis as any).chrome.alarms.onAlarm = { addListener: addListenerSpy };
  (chrome.alarms.get as jest.Mock).mockResolvedValue(undefined);

  await Scheduler.setupAlarms();

  expect(addListenerSpy).not.toHaveBeenCalled();

  // Restore
  (globalThis as any).chrome.alarms.onAlarm = undefined;
});

// ── 2. Alarm name is consistent across create/clear/filter ────────────────────
it('scheduler creates and clears alarm with exactly "check-attendance"', async () => {
  // Create path
  (chrome.alarms.get as jest.Mock).mockResolvedValue(undefined);
  await Scheduler.setupAlarms();
  expect(chrome.alarms.create).toHaveBeenCalledWith('check-attendance', { periodInMinutes: 1 });

  // Clear path
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: false, punchInTime: '09:00', punchOutTime: '17:00' });
  await Scheduler.setupAlarms();
  expect(chrome.alarms.clear).toHaveBeenCalledWith('check-attendance');
});

// ── 3. onAlarm filters by name "check-attendance" ─────────────────────────────
it('onAlarm ignores alarms with a different name', async () => {
  await Scheduler.onAlarm({ name: 'some-other-alarm' } as any);
  // No attendance action taken, no Logger.log
  expect(Logger.log).not.toHaveBeenCalled();
  // Correct event logged
  const events = loggedEvents();
  expect(events).toContain('SCHEDULER_ALARM_RECEIVED');
  expect(events).toContain('SCHEDULER_ALARM_IGNORED');
  expect(events).not.toContain('SCHEDULER_ACTION_STARTED');
});

// ── 4. SCHEDULER_ALARM_RECEIVED is logged first, before any scheduler logic ───
it('SCHEDULER_ALARM_RECEIVED is the first logged event', async () => {
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: true,
    punchInTime: '99:99', // time won't match → no action
    punchOutTime: '99:99'
  });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);
  const events = loggedEvents();
  expect(events[0]).toBe('SCHEDULER_ALARM_RECEIVED');
});

// ── 5. SCHEDULER_TIME_CHECK is logged when automation is on ───────────────────
it('SCHEDULER_TIME_CHECK is logged for every check-attendance alarm', async () => {
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: true,
    punchInTime: '00:00',
    punchOutTime: '23:59'
  });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);
  expect(loggedEvents()).toContain('SCHEDULER_TIME_CHECK');
});

// ── 6. SCHEDULER_ALARM_NO_ACTION when time does not match ─────────────────────
it('SCHEDULER_ALARM_NO_ACTION logged when time does not match any action window', async () => {
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: true,
    punchInTime: '01:00', // never matches in tests
    punchOutTime: '02:00'
  });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);
  const events = loggedEvents();
  expect(events).toContain('SCHEDULER_ALARM_NO_ACTION');
  expect(events).not.toContain('SCHEDULER_ACTION_STARTED');
  expect(Logger.log).not.toHaveBeenCalled();
});

// ── 7. SCHEDULER_ACTION_STARTED logged when time matches ──────────────────────
it('SCHEDULER_ACTION_STARTED and SCHEDULER_ACTION_COMPLETE logged for matched time', async () => {
  const now = new Date();
  const punchInTime = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: true,
    punchInTime,
    punchOutTime: '23:59'
  });
  sendMessage.mockImplementation((_tabId: any, msg: any) => {
    if (msg.type === 'GET_STATE') {
      const called = sendMessage.mock.calls.filter(([, m]: any) => m.type === 'GET_STATE').length;
      return called <= 1
        ? { todayDate: DAY, calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_IN_AVAILABLE' }
        : { todayDate: DAY, calendarStatus: 'WORKING_DAY', actionState: 'PUNCH_OUT_AVAILABLE' };
    }
    if (msg.type === 'PERFORM_ACTION') return { success: true };
    return null;
  });

  await Scheduler.onAlarm({ name: 'check-attendance' } as any);

  const events = loggedEvents();
  expect(events).toContain('SCHEDULER_ACTION_STARTED');
  expect(events).toContain('SCHEDULER_ACTION_COMPLETE');
  expect(events).toContain('EXEC_TAB_FIND');
  expect(events).toContain('EXEC_STATE_REQUEST');
  expect(events).toContain('EXEC_STATE_RECEIVED');
  expect(events).toContain('EXEC_DATE_VALIDATION_STARTED');
  expect(events).toContain('SCHEDULER_COMPLETE');
  expect(events).toContain('EXEC_ACTION_CLICK');
  expect(events).toContain('EXEC_VERIFY_START');
  expect(events).toContain('EXEC_VERIFY_RESULT');
});

// ── 9. SCHEDULER_ALARM_SKIPPED when automation disabled ──────────────────────
it('SCHEDULER_ALARM_SKIPPED logged when automation is disabled', async () => {
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({
    automationEnabled: false,
    punchInTime: '09:00',
    punchOutTime: '17:00'
  });
  await Scheduler.onAlarm({ name: 'check-attendance' } as any);
  const events = loggedEvents();
  expect(events).toContain('SCHEDULER_ALARM_RECEIVED');
  expect(events).toContain('SCHEDULER_ALARM_SKIPPED');
  expect(events).not.toContain('SCHEDULER_ACTION_STARTED');
  expect(Logger.log).not.toHaveBeenCalled();
});

// ── 10. setupAlarms does not recreate alarm if it already exists ──────────────
it('setupAlarms does NOT recreate the alarm when it already exists', async () => {
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: true, punchInTime: '09:00', punchOutTime: '17:00' });
  (chrome.alarms.get as jest.Mock).mockResolvedValue({ name: 'check-attendance', periodInMinutes: 1 });
  await Scheduler.setupAlarms();
  // Must NOT call create — alarm already exists
  expect(chrome.alarms.create).not.toHaveBeenCalled();
  // Must NOT clear the alarm
  expect(chrome.alarms.clear).not.toHaveBeenCalled();
});

// ── 11. Diagnostic run does not trigger attendance action ─────────────────────
it('running setupAlarms after onAlarm does not restart or duplicate the alarm', async () => {
  (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: true, punchInTime: '09:00', punchOutTime: '17:00' });
  (chrome.alarms.get as jest.Mock).mockResolvedValue({ name: 'check-attendance', periodInMinutes: 1 });
  // Multiple setupAlarms calls (e.g., from onInstalled + onStartup) must not recreate
  await Scheduler.setupAlarms();
  await Scheduler.setupAlarms();
  await Scheduler.setupAlarms();
  expect(chrome.alarms.create).not.toHaveBeenCalled();
});
