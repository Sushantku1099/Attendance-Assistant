import { PopupManager } from '../src/popup/popup';
import { StorageManager } from '../src/shared/storage';
import { DateUtils } from '../src/shared/date-utils';

const mockChrome = {
  runtime: {
    sendMessage: jest.fn(),
    lastError: undefined
  }
};

(globalThis as any).chrome = mockChrome;
(globalThis as any).alert = jest.fn();

jest.mock('../src/shared/storage');
jest.mock('../src/shared/date-utils');

describe('PopupManager - Handshake & Initial State', () => {
  let popup: PopupManager;
  let statusDiv: HTMLDivElement;

  beforeEach(() => {
    document.body.innerHTML = `
      <input type="checkbox" id="automationToggle">
      <input type="time" id="punchInTime">
      <input type="time" id="punchOutTime">
      <button id="saveScheduleBtn"></button>
      <input type="date" id="leaveStart">
      <input type="date" id="leaveEnd">
      <button id="addLeaveBtn"></button>
      <ul id="leaveList"></ul>
      <ul id="logsList"></ul>
      <button id="refreshLogsBtn"></button>
      <div id="todayStatus" class="status-badge unknown"></div>
    `;

    jest.clearAllMocks();
    jest.useFakeTimers();

    (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: false, punchInTime: '09:00', punchOutTime: '17:00' });
    (StorageManager.getLogs as jest.Mock).mockResolvedValue([]);
    (DateUtils.getTodayString as jest.Mock).mockReturnValue('2026-09-19');

    statusDiv = document.getElementById('todayStatus') as HTMLDivElement;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('1. Initializes in Automation Disabled state if setting is false', async () => {
    (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: false, punchInTime: '09:00', punchOutTime: '17:00' });

    popup = new PopupManager();
    const promise = popup.updateTodayStatus();
    
    await jest.runAllTimersAsync();
    await promise;

    expect(statusDiv.textContent).toBe('Automation Disabled');
    expect(statusDiv.className).toBe('status-badge unknown');
    expect(mockChrome.runtime.sendMessage.mock.calls.every(([message])=>message.type==='GET_PHONE_STATUS')).toBe(true);
  });

  it('2. Shows Checking dashboard... then Dashboard unavailable if UNKNOWN', async () => {
    (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: true, punchInTime: '09:00', punchOutTime: '17:00' });
    mockChrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (msg.type === 'GET_TODAY_STATUS' && cb) cb({ status: 'UNKNOWN' });
    });

    popup = new PopupManager();
    const promise = popup.updateTodayStatus();
    
    await Promise.resolve(); // Wait for getSettings microtask

    expect(statusDiv.textContent).toBe('Checking dashboard...');
    expect(statusDiv.className).toBe('status-badge checking');
    
    await jest.runAllTimersAsync();
    await promise;

    expect(statusDiv.textContent).toBe('Dashboard unavailable');
    expect(statusDiv.className).toBe('status-badge unknown');
  });

  it.each(['WORKING_DAY','HOLIDAY','LEAVE'])('Shows canonical %s state returned from background', async (status) => {
    (StorageManager.getSettings as jest.Mock).mockResolvedValue({ automationEnabled: true, punchInTime: '09:00', punchOutTime: '17:00' });
    mockChrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (msg.type === 'GET_TODAY_STATUS' && cb) cb({ status });
    });

    popup = new PopupManager();
    const promise = popup.updateTodayStatus();
    
    await jest.runAllTimersAsync();
    await promise;

    expect(statusDiv.textContent).toBe(status.replace('_',' '));
    expect(statusDiv.className).toBe(`status-badge ${status.toLowerCase()}`);
  });
});
