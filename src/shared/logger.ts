import { StorageManager } from './storage';
import { ActionType, LogEntry, StatusType } from './types';

export class Logger {
  static async log(action: ActionType | 'SYSTEM', status: StatusType, reason: string, websiteDate?: string): Promise<void> {
    const entry: LogEntry = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      date: websiteDate || 'UNVERIFIED',
      action,
      status,
      reason
    };
    
    await StorageManager.addLog(entry);
    console.log(`[Attendance Assistant] ${action} - ${status}: ${reason}`);
  }
}
