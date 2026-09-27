export interface AppSettings {
  automationEnabled: boolean;
  punchInTime: string; // Format HH:MM 24h
  punchOutTime: string; // Format HH:MM 24h
}

export type ActionType = 'PUNCH_IN' | 'PUNCH_OUT';
export type StatusType = 
  | 'SUCCESS' 
  | 'SKIPPED_HOLIDAY' 
  | 'SKIPPED_LEAVE' 
  | 'SKIPPED_ALREADY_DONE'
  | 'UNKNOWN_DATE' 
  | 'UNKNOWN_STATE' 
  | 'ACTION_FAILED'
  | 'WEBSITE_UNAVAILABLE'
  | 'DASHBOARD_UNAVAILABLE'
  | 'LOGIN_REQUIRED' | 'MISSED_SCHEDULE_WINDOW' | 'PHONE_NOTIFICATION_FAILED' | 'AUTH_REQUIRED' | 'PUSH_EXPIRED'
  | 'FAILED';

export interface LogEntry {
  id: string;
  timestamp: number;
  date: string; // YYYY-MM-DD
  action: ActionType | 'SYSTEM';
  status: StatusType;
  reason: string;
}

export interface AppState {
  settings: AppSettings;
  logs: LogEntry[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  automationEnabled: false,
  punchInTime: '11:30',
  punchOutTime: '20:00'
};

export type DayStatus = 'WORKING_DAY' | 'HOLIDAY' | 'LEAVE' | 'UNKNOWN';
export type AttendanceState = 'PUNCH_IN_AVAILABLE' | 'PUNCH_OUT_AVAILABLE' | 'UNKNOWN';

export interface MessagePayload {
  type: string;
  [key: string]: any;
}

export interface NotificationEvent {
  eventId: string;
  type:
    | 'PUNCH_IN_SUCCESS'
    | 'PUNCH_OUT_SUCCESS'
    | 'SKIPPED_HOLIDAY'
    | 'SKIPPED_LEAVE'
    | 'SKIPPED_ALREADY_DONE'
    | 'ACTION_FAILED'
    | 'UNKNOWN_DATE'
    | 'UNKNOWN_STATE'
    | 'WEBSITE_UNAVAILABLE'
    | 'DASHBOARD_UNAVAILABLE'
    | 'LOGIN_REQUIRED' | 'AUTH_REQUIRED' | 'PUSH_EXPIRED'
    | 'TEST_NOTIFICATION';
  date: string;
  message: string;
}
