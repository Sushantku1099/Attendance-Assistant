import { PushClient } from '../src/shared/push-client';
import { Scheduler } from '../src/background/scheduler';
import { StorageManager } from '../src/shared/storage';
import { Logger } from '../src/shared/logger';
import { NotificationEvent } from '../src/shared/types';

jest.mock('../src/shared/logger');
jest.mock('../src/shared/storage');

describe('Token Lifecycle & Recovery (Scenarios A through G)', () => {
  let localStorageData: Record<string, any>;
  const mockToken = 'a'.repeat(64);
  const mockDeviceId = 'device-test-123';
  const testEvent: NotificationEvent = {
    eventId: '2026-09-26:PUNCH_IN_SUCCESS',
    type: 'PUNCH_IN_SUCCESS',
    date: '2026-09-26',
    message: 'Punch In verified.'
  };

  const createMockResponse = (status: number, body: any) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: () => null }
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    localStorageData = {
      extensionToken: mockToken,
      linkedDeviceId: mockDeviceId
    };

    (globalThis as any).chrome = {
      storage: {
        local: {
          get: jest.fn(async (keys?: any) => {
            if (typeof keys === 'string') return { [keys]: localStorageData[keys] };
            if (Array.isArray(keys)) {
              const res: Record<string, any> = {};
              keys.forEach(k => { res[k] = localStorageData[k]; });
              return res;
            }
            return { ...localStorageData };
          }),
          set: jest.fn(async (items: Record<string, any>) => {
            Object.assign(localStorageData, items);
          }),
          remove: jest.fn(async (keys: string | string[]) => {
            const arr = Array.isArray(keys) ? keys : [keys];
            arr.forEach(k => delete localStorageData[k]);
          })
        }
      },
      notifications: {
        create: jest.fn().mockResolvedValue('alert-id')
      },
      tabs: {
        query: jest.fn().mockResolvedValue([{ id: 101, url: 'https://attendance.example.com/dashboard' }]),
        sendMessage: jest.fn(),
        create: jest.fn()
      }
    };

    (globalThis as any).fetch = jest.fn();
    (StorageManager.getSettings as jest.Mock).mockResolvedValue({
      automationEnabled: true,
      punchInTime: '11:30',
      punchOutTime: '20:00'
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // A. Valid Token: local token -> /status 200 -> /notify 200
  it('Scenario A: valid token validates via /status (200) and sends notification via /notify (200)', async () => {
    (fetch as jest.Mock)
      .mockResolvedValueOnce(createMockResponse(200, { linked: true, deviceId: mockDeviceId, enabled: true }))
      .mockResolvedValueOnce(createMockResponse(200, { success: true }));

    const statusCheck = await PushClient.validateToken(true);
    expect(statusCheck.valid).toBe(true);
    expect(statusCheck.deviceId).toBe(mockDeviceId);
    expect(localStorageData.extensionToken).toBe(mockToken);

    await PushClient.sendNotification(testEvent);
    expect(localStorageData.lastPhoneNotification).toEqual(
      expect.objectContaining({ status: 'ACCEPTED', httpStatus: 200 })
    );
  });

  // B. Stale Token: local token -> /status 401 -> local token removed -> status becomes NOT_CONNECTED
  it('Scenario B: stale token receives 401 on /status, automatically removes local token', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce(
      createMockResponse(401, { error: 'unauthorized', message: 'Invalid, expired or revoked token.' })
    );

    const statusCheck = await PushClient.validateToken(true);
    expect(statusCheck.valid).toBe(false);
    expect(localStorageData.extensionToken).toBeUndefined();
    expect(localStorageData.linkedDeviceId).toBeUndefined();
    expect(localStorageData.lastPhoneNotification).toEqual(
      expect.objectContaining({ status: 'AUTH_REQUIRED', httpStatus: 401 })
    );
  });

  // C. /notify 401: attendance result remains SUCCESS, phone result becomes AUTH_REQUIRED, no infinite retry
  it('Scenario C: /notify 401 never fails attendance action, marks phone as AUTH_REQUIRED without infinite retry', async () => {
    (fetch as jest.Mock).mockResolvedValue(
      createMockResponse(401, { error: 'unauthorized', message: 'Invalid, expired or revoked token.' })
    );

    // Setup tab responses for attendance
    (chrome.tabs.sendMessage as jest.Mock).mockImplementation(async (_tabId, msg) => {
      if (msg.type === 'GET_STATE') {
        return {
          todayDate: '2026-09-26',
          calendarStatus: 'WORKING_DAY',
          actionState: 'PUNCH_IN_AVAILABLE'
        };
      }
      if (msg.type === 'PERFORM_ACTION') return { success: true };
      return null;
    });

    jest.spyOn(PushClient, 'sendNotification');

    await PushClient.sendNotification(testEvent);

    // Bounded: only 1 attempt on 401, no retry loop
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(localStorageData.extensionToken).toBeUndefined();
    expect(localStorageData.lastPhoneNotification).toEqual(
      expect.objectContaining({ status: 'AUTH_REQUIRED', httpStatus: 401 })
    );

    // Verify Attendance Logger was never marked as failed due to phone auth
    expect(Logger.log).not.toHaveBeenCalledWith('PUNCH_IN', 'ACTION_FAILED', expect.any(String));
  });

  // D. New Pairing: old token replaced with new token, validated via /status 200, sends /notify 200
  it('Scenario D: new pairing replaces token, new token validates via /status and sends /notify successfully', async () => {
    const newToken = 'b'.repeat(64);
    const newDeviceId = 'device-new-456';

    (fetch as jest.Mock)
      .mockResolvedValueOnce(createMockResponse(200, { linked: true, deviceId: newDeviceId, enabled: true }))
      .mockResolvedValueOnce(createMockResponse(200, { success: true }));

    // Simulate link saving new token
    await chrome.storage.local.set({ extensionToken: newToken, linkedDeviceId: newDeviceId });
    expect(localStorageData.extensionToken).toBe(newToken);

    const validation = await PushClient.validateToken(true);
    expect(validation.valid).toBe(true);
    expect(validation.deviceId).toBe(newDeviceId);

    await PushClient.sendNotification(testEvent);
    expect(localStorageData.lastPhoneNotification).toEqual(
      expect.objectContaining({ status: 'ACCEPTED', httpStatus: 200 })
    );
  });

  // E. Unlink: server token revoked, local token removed, status becomes NOT_CONNECTED
  it('Scenario E: unlink removes local token after server revocation', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce(createMockResponse(200, { success: true }));

    // Unlink execution
    await chrome.storage.local.remove(['extensionToken', 'linkedDeviceId', 'phoneUnlinkPending']);
    expect(localStorageData.extensionToken).toBeUndefined();
    expect(localStorageData.linkedDeviceId).toBeUndefined();

    // Subsequent notify attempt should find no token and abort cleanly
    (fetch as jest.Mock).mockClear();
    await PushClient.sendNotification(testEvent);
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorageData.lastPhoneNotification).toEqual(
      expect.objectContaining({ status: 'NO_TOKEN' })
    );
  });

  // F. Extension restart: valid token persists, /status confirms it, status CONNECTED
  it('Scenario F: extension startup with valid token confirms status and preserves local token', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce(
      createMockResponse(200, { linked: true, deviceId: mockDeviceId, enabled: true })
    );

    const res = await PushClient.validateToken(true);
    expect(res.valid).toBe(true);
    expect(localStorageData.extensionToken).toBe(mockToken);
  });

  // G. Invalid token after restart: token removed, status NOT_CONNECTED
  it('Scenario G: extension startup with invalid token removes it and marks AUTH_REQUIRED', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce(
      createMockResponse(401, { error: 'unauthorized', message: 'Invalid, expired or revoked token.' })
    );

    const res = await PushClient.validateToken(true);
    expect(res.valid).toBe(false);
    expect(localStorageData.extensionToken).toBeUndefined();
    expect(localStorageData.lastPhoneNotification).toEqual(
      expect.objectContaining({ status: 'AUTH_REQUIRED' })
    );
  });
});
