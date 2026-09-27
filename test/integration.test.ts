import { Scheduler } from '../src/background/scheduler';
import { StorageManager } from '../src/shared/storage';
import { NotificationService } from '../src/background/notification-service';
import { DateUtils } from '../src/shared/date-utils';
import { Logger } from '../src/shared/logger';

// Mock chrome API
jest.mock('../src/background/notification-service', () => ({
  NotificationService: {
    notifySuccess: jest.fn(),
    notifySkipped: jest.fn(),
    notifyFailure: jest.fn()
  }
}));

jest.mock('../src/shared/date-utils', () => ({
  DateUtils: {
    parseTime: jest.fn(),
    isCurrentMonthYear: jest.fn()
  }
}));

const mockChrome = {
  alarms: {
    clearAll: jest.fn(),
    create: jest.fn(),
  },
  storage: {
    local: {
      get: jest.fn(),
      set: jest.fn(),
    }
  },
  tabs: {
    query: jest.fn(),
    sendMessage: jest.fn(),
    create: jest.fn()
  },
  notifications: {
    create: jest.fn(),
  }
};

(globalThis as any).chrome = mockChrome;

// Mock dependencies
jest.mock('../src/shared/storage');
jest.mock('../src/shared/logger');
jest.mock('../src/shared/date-utils');

describe('Integration - Scheduler End-to-End', () => {
  let mockTabId = 123;
  let defaultSettings: any;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockChrome.tabs.sendMessage.mockReset().mockResolvedValue({todayDate:"2026-09-19",calendarStatus:"WORKING_DAY",actionState:"PUNCH_IN_AVAILABLE"});
    
    defaultSettings = {
      automationEnabled: true,
      punchInTime: '09:00',
      punchOutTime: '17:00'
    };

    (StorageManager.getSettings as jest.Mock).mockResolvedValue(defaultSettings);
    (NotificationService.notifySuccess as jest.Mock).mockClear();
    (NotificationService.notifySkipped as jest.Mock).mockClear();
    (NotificationService.notifyFailure as jest.Mock).mockClear();
    (DateUtils.parseTime as jest.Mock).mockImplementation((t) => {
      const [h, m] = t.split(':');
      return { hours: parseInt(h, 10), minutes: parseInt(m, 10) };
    });
    
    mockChrome.storage.local.get.mockResolvedValue({});
    mockChrome.tabs.query.mockResolvedValue([{ id: mockTabId, url: 'https://attendance.example.com/dashboard' }]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const runSchedulerForTime = async (hours: number, minutes: number) => {
    jest.setSystemTime(new Date(2026, 8, 19, hours, minutes));
    const alarmPromise = Scheduler.onAlarm({ name: 'check-attendance' } as chrome.alarms.Alarm);
    await jest.advanceTimersByTimeAsync(15000);
    await alarmPromise;
    

  };

  it('1. Opens dashboard if tab not found', async () => {
    mockChrome.tabs.query.mockResolvedValue([]);
    mockChrome.tabs.create.mockResolvedValue({ id: 999, url: 'https://attendance.example.com/dashboard' });
    let getStateCalls = 0;
    mockChrome.tabs.sendMessage.mockImplementation(async (tabId, msg) => {
      if (msg.type === 'GET_STATE') {
        getStateCalls++;
        if (getStateCalls <= 1) { // 1 for open wait, 1 for pre-check
          return {
            todayDate: '2026-09-19',
            calendarStatus: 'WORKING_DAY',
            actionState: 'PUNCH_IN_AVAILABLE'
          };
        }
        return { todayDate:'2026-09-19', calendarStatus:'WORKING_DAY', actionState: 'PUNCH_OUT_AVAILABLE' }; // post-action verification
      }
      if (msg.type === 'PERFORM_ACTION') return { success: true };
      return null;
    });

    await runSchedulerForTime(9, 0);

    expect(mockChrome.tabs.create).toHaveBeenCalledWith({
      url: 'https://attendance.example.com/dashboard',
      active: false
    });
    expect(NotificationService.notifySuccess).toHaveBeenCalled();
  });

  it('2. Returns UNKNOWN_DATE if dashboard date is missing/invalid', async () => {
    mockChrome.tabs.sendMessage.mockResolvedValueOnce({
      todayDate: null,
      calendarStatus: 'WORKING_DAY'
    });

    await runSchedulerForTime(9, 0);

    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'UNKNOWN_DATE', expect.any(String), undefined);
  });

  it('3. Skips action if state is HOLIDAY', async () => {
    mockChrome.tabs.sendMessage.mockResolvedValueOnce({
      todayDate: '2026-09-19',
      calendarStatus: 'HOLIDAY'
    });

    await runSchedulerForTime(9, 0);

    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SKIPPED_HOLIDAY', expect.any(String), '2026-09-19');
  });

  it('4. Skips action if Website LEAVE', async () => {
    mockChrome.tabs.sendMessage.mockResolvedValueOnce({
      todayDate: '2026-09-19',
      calendarStatus: 'LEAVE'
    });

    await runSchedulerForTime(9, 0);

    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SKIPPED_LEAVE', expect.any(String), '2026-09-19');
  });

  it('6. Skips if already done (Duplicate Protection)', async () => {
    // Lock key indicates SUCCESS
    mockChrome.storage.local.get.mockResolvedValue({ '2026-09-19:PUNCH_IN': 'SUCCESS' });
    
    mockChrome.tabs.sendMessage.mockResolvedValueOnce({
      todayDate: '2026-09-19',
      calendarStatus: 'WORKING_DAY'
    });

    await runSchedulerForTime(9, 0);

    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SKIPPED_ALREADY_DONE', expect.any(String), '2026-09-19');
  });

  it('7. Fails if action state does not match expected state (e.g. disabled or already punched in)', async () => {
    mockChrome.storage.local.get.mockResolvedValue({});
    
    mockChrome.tabs.sendMessage.mockResolvedValueOnce({
      todayDate: '2026-09-19',
      calendarStatus: 'WORKING_DAY',
      actionState: 'UNKNOWN' // or PUNCH_OUT_AVAILABLE while trying to punch in
    });

    await runSchedulerForTime(9, 0);

    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'UNKNOWN_STATE', expect.any(String), '2026-09-19');
  });

  it('8. Completes full pipeline successfully with post-action verification', async () => {
    mockChrome.storage.local.get.mockResolvedValue({});
    
    let getStateCalls = 0;
    mockChrome.tabs.sendMessage.mockImplementation(async (tabId, msg) => {
      if (msg.type === 'GET_STATE') {
        getStateCalls++;
        // Pre-action state
        if (getStateCalls <= 1) {
          return {
            todayDate: '2026-09-19',
            calendarStatus: 'WORKING_DAY',
            actionState: 'PUNCH_IN_AVAILABLE'
          };
        }
        // Post-action verification
        return { todayDate:'2026-09-19', calendarStatus:'WORKING_DAY', actionState: 'PUNCH_OUT_AVAILABLE' };
      }
      if (msg.type === 'PERFORM_ACTION') return { success: true };
    });

    await runSchedulerForTime(9, 0);


    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'SUCCESS', expect.any(String), '2026-09-19');
    expect(mockChrome.storage.local.set).toHaveBeenCalledWith({ '2026-09-19:PUNCH_IN': 'SUCCESS' });
  });

  it('9. ACTION_FAILED if post-action verification timeouts', async () => {
    mockChrome.storage.local.get.mockResolvedValue({});
    
    mockChrome.tabs.sendMessage.mockImplementation(async (tabId, msg) => {
      if (msg.type === 'GET_STATE') {
        return {
          todayDate: '2026-09-19',
          calendarStatus: 'WORKING_DAY',
          actionState: 'PUNCH_IN_AVAILABLE' // Never changes
        };
      }
      if (msg.type === 'PERFORM_ACTION') return { success: true };
    });

    await runSchedulerForTime(9, 0);

    // Initial check + action + 10 retries
    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'ACTION_FAILED', expect.any(String), '2026-09-19');
  });

  it('10. DASHBOARD_UNAVAILABLE when an opened tab never becomes ready', async () => {
    mockChrome.tabs.query.mockResolvedValue([]);
    mockChrome.tabs.create.mockResolvedValue({ id: 999 });
    // All sendMessage calls fail (tab never becomes ready)
    mockChrome.tabs.sendMessage.mockRejectedValue(new Error('tab not ready'));

    await runSchedulerForTime(9, 0);

    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'DASHBOARD_UNAVAILABLE', expect.any(String), undefined);
  });

  it('11. DASHBOARD_UNAVAILABLE when calendar status is UNKNOWN', async () => {
    mockChrome.tabs.sendMessage.mockResolvedValueOnce({
      todayDate: '2026-09-19',
      calendarStatus: 'UNKNOWN'
    });

    await runSchedulerForTime(9, 0);

    expect(Logger.log).toHaveBeenCalledWith('PUNCH_IN', 'DASHBOARD_UNAVAILABLE', expect.any(String), undefined);
  });

  describe('ensureAttendanceTab', () => {
    it('1. Automation ON + no tab => dashboard tab creation requested', async () => {
      mockChrome.tabs.query.mockResolvedValue([]);
      mockChrome.tabs.create.mockResolvedValue({ id: 999, url: 'https://attendance.example.com/dashboard' });
      mockChrome.tabs.sendMessage.mockResolvedValueOnce({
        todayDate: '2026-09-19',
        calendarStatus: 'WORKING_DAY',
        actionState: 'PUNCH_IN_AVAILABLE'
      });

      const promise = Scheduler.ensureAttendanceTab();
      await jest.runAllTimersAsync();
      const tab = await promise;
      
      expect(mockChrome.tabs.create).toHaveBeenCalledWith({ url: 'https://attendance.example.com/dashboard', active: false });
      expect(tab).toEqual({ id: 999, url: 'https://attendance.example.com/dashboard' });
    });

    it('2. Automation ON + existing attendance tab => existing tab reused', async () => {
      mockChrome.tabs.query.mockResolvedValue([{ id: 123, url: 'https://attendance.example.com/dashboard' }]);
      
      const tab = await Scheduler.ensureAttendanceTab();
      
      expect(mockChrome.tabs.create).not.toHaveBeenCalled();
      expect(tab).toEqual({ id: 123, url: 'https://attendance.example.com/dashboard' });
    });

    it('3. Automation ON + duplicate existing tabs => one appropriate tab reused; no new duplicate', async () => {
      mockChrome.tabs.query.mockResolvedValue([
        { id: 111, url: 'https://attendance.example.com/dashboard' },
        { id: 222, url: 'https://attendance.example.com/dashboard' }
      ]);
      
      const tab = await Scheduler.ensureAttendanceTab();
      
      expect(mockChrome.tabs.create).not.toHaveBeenCalled();
      expect(tab).toEqual({ id: 111, url: 'https://attendance.example.com/dashboard' });
    });

    it('7. Automation OFF => no tab creation', async () => {
      (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: false, punchInTime: '09:00', punchOutTime: '17:00' });
      
      const tab = await Scheduler.ensureAttendanceTab();
      
      expect(mockChrome.tabs.create).not.toHaveBeenCalled();
      expect(tab).toBeUndefined();
    });

    it('8. Opening dashboard does not trigger attendance action', async () => {
      mockChrome.tabs.query.mockResolvedValue([]);
      mockChrome.tabs.create.mockResolvedValue({ id: 999, url: 'https://attendance.example.com/dashboard' });
      mockChrome.tabs.sendMessage.mockResolvedValueOnce({
        todayDate: '2026-09-19',
        calendarStatus: 'WORKING_DAY',
        actionState: 'PUNCH_IN_AVAILABLE'
      });

      const promise = Scheduler.ensureAttendanceTab();
      await jest.runAllTimersAsync();
      await promise;
      
      // It should only send GET_STATE to wait for readiness
      expect(mockChrome.tabs.sendMessage).toHaveBeenCalledTimes(1);
      const callArgs = mockChrome.tabs.sendMessage.mock.calls[0];
      expect(callArgs[1].type).toBe('GET_STATE');
      // No PERFORM_ACTION should be called
    });
  });
});
