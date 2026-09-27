import { AppSettings, AppState, DEFAULT_SETTINGS, LogEntry } from './types';

export class StorageManager {
  static async getSettings(): Promise<AppSettings> {
    const data = await chrome.storage.local.get('settings');
    return { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  }

  static async setSettings(settings: AppSettings): Promise<void> {
    await chrome.storage.local.set({ settings });
  }



  static async getLogs(): Promise<LogEntry[]> {
    const data = await chrome.storage.local.get('logs');
    return (data.logs as LogEntry[]) || [];
  }

  static async addLog(log: LogEntry): Promise<void> {
    const logs = await this.getLogs();
    logs.unshift(log);
    
    // Keep max 200 logs
    if (logs.length > 200) {
      logs.length = 200;
    }
    
    await chrome.storage.local.set({ logs });
  }
}
