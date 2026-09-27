import { Dashboard } from './dashboard';
import { Scheduler } from './scheduler';
import { NotificationService } from './notification-service';
import { PushClient } from '../shared/push-client';

// ─── Service-Worker top-level startup ────────────────────────────────────────
console.log(JSON.stringify({
  event: 'SW_START',
  ts: new Date().toISOString(),
  epoch: Date.now()
}));

// Never print exception messages: platform/network errors can contain private data.
function backgroundTask(operation: string, task: () => Promise<unknown>): void {
  try {
    void task().catch(() => console.error(JSON.stringify({event:'SW_TASK_ERROR',operation,ts:new Date().toISOString()})));
  } catch {
    console.error(JSON.stringify({event:'SW_TASK_ERROR',operation,ts:new Date().toISOString()}));
  }
}

// ─── onInstalled ─────────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener((details) => {
  console.log(JSON.stringify({ event: 'SW_INSTALLED', reason: details.reason, ts: new Date().toISOString() }));
  backgroundTask('setup_alarms', () => Scheduler.setupAlarms());
  backgroundTask('ensure_dashboard', () => Scheduler.ensureAttendanceTab());
  backgroundTask('validate_token', () => PushClient.validateToken());
});

// ─── onStartup ───────────────────────────────────────────────────────────────
chrome.runtime.onStartup.addListener(() => {
  console.log(JSON.stringify({ event: 'SW_STARTUP', ts: new Date().toISOString() }));
  backgroundTask('setup_alarms', () => Scheduler.setupAlarms());
  backgroundTask('ensure_dashboard', () => Scheduler.ensureAttendanceTab());
  backgroundTask('validate_token', () => PushClient.validateToken());
});

// ─── Message Handler ─────────────────────────────────────────────────────────
// Listener is registered exactly once at module scope.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return false;

  if (request.type === 'DIAGNOSTIC_NOTIFICATION' && sender.url === chrome.runtime.getURL('options.html')) {
    NotificationService.sendDiagnostic()
      .then(() => sendResponse({ success: true }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if(request.type==='GET_PHONE_STATUS'){
    PushClient.validateToken(true).then(result=>sendResponse(result)).catch(()=>sendResponse({valid:false,state:'ERROR'}));
    return true;
  }

  if (request.type === 'TEST_SCHEDULER_ACTION') {
    Scheduler.dryRun().then(result => sendResponse({success:true,result}))
      .catch(() => sendResponse({success:false,error:'diagnostic_failed'}));
    return true;
  }

  if (request.type === 'SCHEDULE_UPDATED') {
    backgroundTask('setup_alarms', () => Scheduler.setupAlarms());
    backgroundTask('ensure_dashboard', () => Scheduler.ensureAttendanceTab());
    sendResponse({ success: true });
    return true;
  }

  // ── Safe diagnostic: returns current alarm state without performing attendance ──
  if (request.type === 'DEBUG_ALARM_STATUS') {
    chrome.alarms.get('check-attendance')
      .then((alarm) => sendResponse({ alarm: alarm ?? null, ts: new Date().toISOString() }))
      .catch(() => sendResponse({ alarm: null, error: 'alarms.get failed' }));
    return true;
  }

  if (request.type === 'GET_TODAY_STATUS') {
    Dashboard.prepare().then(result=>sendResponse({status:result.status==='DASHBOARD_READY'?result.state?.calendarStatus||'UNKNOWN':result.status,dashboard:result.status,reason:result.reason}))
      .catch(()=>sendResponse({status:'DASHBOARD_UNAVAILABLE'}));
    return true;
  }
});

// ─── Alarm Listener ──────────────────────────────────────────────────────────
// Registered exactly once at module scope — NOT inside any function that runs repeatedly.
// The only runtime alarm registration; lifecycle callbacks never register another.
chrome.alarms.onAlarm.addListener((alarm) => {
  // FIRST LINE: unconditional diagnostic log before any scheduler logic.
  // This fires even if Scheduler.onAlarm subsequently throws or returns early.
  console.log('[Attendance Assistant] ALARM_FIRED', JSON.stringify({
    event: 'ALARM_FIRED',
    name: alarm.name,
    epoch: Date.now(),
    ts: new Date().toISOString(),
    scheduledTime: alarm.scheduledTime ?? null,
    periodInMinutes: alarm.periodInMinutes ?? null
  }));

  backgroundTask('alarm_dispatch', () => Scheduler.onAlarm(alarm));
});
console.log(JSON.stringify({event:'ALARM_LISTENER_REGISTERED',traceVersion:'alarm-trace-v1',ts:new Date().toISOString()}));

// Register all listeners synchronously before starting fallible initialization.
backgroundTask('storage_access', () => chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'}));
backgroundTask('setup_alarms', () => Scheduler.setupAlarms());
backgroundTask('validate_token', () => PushClient.validateToken());

// DevTools runs in this sender context, which runtime.sendMessage excludes.
// A direct read-only diagnostic is available in the service-worker console.
Object.assign(globalThis, {testSchedulerAction: async () => ({success:true,result:await Scheduler.dryRun()})});
