import { Dashboard, DashboardResult } from './dashboard';
import { StorageManager } from '../shared/storage';
import { DateUtils } from '../shared/date-utils';
import { StatusType } from '../shared/types';
import { NotificationService } from './notification-service';

const MAX_VERIFICATION_RETRIES = 10;
const VERIFICATION_DELAY_MS = 1000;

type Action = 'PUNCH_IN' | 'PUNCH_OUT';
type ExpectedState = 'PUNCH_IN_AVAILABLE' | 'PUNCH_OUT_AVAILABLE';
export type DryRunResult = { event: string; action?: Action; date?: string; reason: string; dryRun: true };

export class Scheduler {
  private static dryRunLocks = new Set<string>();
  private static running = false;
  /** Test-only: override tab message timeout (default 3000ms in production). */
  static _tabTimeoutMs = 3000;
  /** Test-only: override post-action verification delay (default 1000ms in production). */
  static _verifyDelayMs = VERIFICATION_DELAY_MS;
  private static async sendToTab(tabId: number, message: unknown, timeoutMs = Scheduler._tabTimeoutMs): Promise<any> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        chrome.tabs.sendMessage(tabId, message),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('dashboard_timeout')), timeoutMs); })
      ]);
    } finally { if (timer) clearTimeout(timer); }
  }
  static async setupAlarms() {
    
    const settings = await StorageManager.getSettings();
    if (!settings.automationEnabled) { await chrome.alarms.clear('check-attendance'); console.log(JSON.stringify({event:'ALARM_SETUP',decision:'disabled_cleared'})); return; }

    const alarm = await chrome.alarms.get('check-attendance');
    if (alarm) { console.log(JSON.stringify({event:'ALARM_SETUP',decision:'existing_preserved',scheduledTime:alarm.scheduledTime??null,periodInMinutes:alarm.periodInMinutes??null})); return; }
    await chrome.alarms.create('check-attendance', { periodInMinutes: 1 });
    console.log('[Attendance Assistant] Scheduled 1-minute check alarm.');
  }

  static async onAlarm(alarm: chrome.alarms.Alarm) {
    console.log(JSON.stringify({ event: 'SCHEDULER_ALARM_RECEIVED', name: alarm.name, ts: new Date().toISOString() }));
    if (alarm.name !== 'check-attendance') {
      console.log(JSON.stringify({ event: 'SCHEDULER_ALARM_IGNORED', name: alarm.name }));
      return;
    }

    let ownsCycle=false;
    try {
      const settings = await StorageManager.getSettings();
      if (!settings.automationEnabled) {
        console.log(JSON.stringify({ event: 'SCHEDULER_ALARM_SKIPPED', reason: 'automation_disabled' }));
        return;
      }
  
      if(this.running){console.log(JSON.stringify({event:'SCHEDULER_ALREADY_RUNNING'}));return;}
      this.running=true; ownsCycle=true;
      await this.recordScheduleGap(settings);
      const prepared=await Dashboard.prepare();
      const {actionType, expectedState} = this.scheduledDecision(settings);

      if (actionType && expectedState) {

        console.log(JSON.stringify({ event: 'SCHEDULER_ACTION_STARTED', action: actionType }));
        try { await this.executeAction(actionType, expectedState, undefined, prepared); }
        catch { console.error(JSON.stringify({ event: 'SCHEDULER_ACTION_UNCAUGHT', action: actionType })); }
        finally {
          this.running = false;
          console.log(JSON.stringify({ event: 'SCHEDULER_ACTION_COMPLETE', action: actionType }));
        }
      } else {
        await this.executeAction(null,null,undefined,prepared);
        console.log(JSON.stringify({ event: 'SCHEDULER_ALARM_NO_ACTION', reason: 'time_not_matched' }));
      }
    } finally {
      if(ownsCycle)this.running=false;
      console.log(JSON.stringify({event:'SCHEDULER_COMPLETE',ts:new Date().toISOString()}));
    }
  }
  private static async recordScheduleGap(settings: Awaited<ReturnType<typeof StorageManager.getSettings>>) {
    // These epochs measure schedule continuity only. Never use them for attendance dates or locks.
    const now=Date.now(), schedule=`${settings.punchInTime}/${settings.punchOutTime}`;
    try {
      const {schedulerLastCheck}=await chrome.storage.local.get('schedulerLastCheck') as {schedulerLastCheck?:{epoch:number;schedule:string}};
      if(schedulerLastCheck?.schedule===schedule && now>schedulerLastCheck.epoch){
        for(const [action,time] of [['PUNCH_IN',settings.punchInTime],['PUNCH_OUT',settings.punchOutTime]]){
          const parsed=DateUtils.parseTime(time);const scheduled=new Date(now);scheduled.setHours(parsed.hours,parsed.minutes,0,0);
          if(schedulerLastCheck.epoch<scheduled.getTime() && now>=scheduled.getTime()+60000){
            const result={event:'MISSED_SCHEDULE_WINDOW',action,reason:'browser_or_scheduler_unavailable',timestamp:now};
            console.log(JSON.stringify(result));await chrome.storage.local.set({lastSchedulerDiagnostic:result});
          }
        }
      }
      await chrome.storage.local.set({schedulerLastCheck:{epoch:now,schedule}});
    }catch{/* diagnostic persistence cannot change attendance */}
  }

  private static scheduledDecision(settings: Awaited<ReturnType<typeof StorageManager.getSettings>>) {
    const now = new Date();
    const currentHours = now.getHours();
    const currentMinutes = now.getMinutes();
  
    const inTime = DateUtils.parseTime(settings.punchInTime);
    const outTime = DateUtils.parseTime(settings.punchOutTime);
  
    let actionType: 'PUNCH_IN' | 'PUNCH_OUT' | null = null;
    let expectedState: 'PUNCH_IN_AVAILABLE' | 'PUNCH_OUT_AVAILABLE' | null = null;
  
    if (currentHours === inTime.hours && currentMinutes === inTime.minutes) {
      actionType = 'PUNCH_IN';
      expectedState = 'PUNCH_IN_AVAILABLE';
    } else if (currentHours === outTime.hours && currentMinutes === outTime.minutes) {
      actionType = 'PUNCH_OUT';
      expectedState = 'PUNCH_OUT_AVAILABLE';
    }
  
    console.log(JSON.stringify({
      event: 'SCHEDULER_TIME_CHECK',
      // Diagnostic only — NOT used as attendance date; website DOM is authoritative.
      localTime: `${String(currentHours).padStart(2,'0')}:${String(currentMinutes).padStart(2,'0')}`,
      punchInTime: settings.punchInTime,
      punchOutTime: settings.punchOutTime,
      actionDecision: actionType ?? 'NO_ACTION'
    }));
  
    return {actionType, expectedState};
  }

  static async dryRun(): Promise<DryRunResult> {
    let outcome: DryRunResult = {event:'DASHBOARD_UNAVAILABLE',reason:'diagnostic_read_failed',dryRun:true};
    try {
      const settings=await StorageManager.getSettings();
      if(!settings.automationEnabled)return {event:'SCHEDULER_ALARM_SKIPPED',reason:'automation_disabled',dryRun:true};
      const prepared=await Dashboard.prepare();
      const {actionType,expectedState}=this.scheduledDecision(settings);
      await this.executeAction(actionType,expectedState,value=>{outcome=value;},prepared);
      return outcome;
    }catch{return outcome;}
    finally{console.log(JSON.stringify({event:'SCHEDULER_COMPLETE',dryRun:true}));}
  }

  private static async executeAction(action: Action | null, expectedState: ExpectedState | null, diagnostic?: (result: DryRunResult) => void, prepared?: DashboardResult) {
    let websiteDate: string | undefined;
    const report = async (action: Action | null, status: StatusType, reason: string, date?: string) => {
      if (diagnostic) {
        const result: DryRunResult = {event:status,action:action??undefined,date:date ?? websiteDate,reason,dryRun:true};
        console.log(JSON.stringify(result)); diagnostic(result);
      } else if(action) await this.notifyAndLog(action,status,reason,date ?? websiteDate);
    };
    console.log(JSON.stringify({event:'EXEC_TAB_FIND',action}));
    const dashboard=prepared || await Dashboard.prepare();
    if(dashboard.status!=='DASHBOARD_READY' || !dashboard.tab?.id){
      await report(action,dashboard.status==='LOGIN_REQUIRED'?'LOGIN_REQUIRED':dashboard.status==='TAB_NOT_FOUND'?'WEBSITE_UNAVAILABLE':'DASHBOARD_UNAVAILABLE',dashboard.reason);
      return;
    }
    const tab=dashboard.tab;
    console.log(JSON.stringify({event:'EXEC_TAB_FOUND',action,tabId:tab.id}));
    try {
      console.log(JSON.stringify({event:'EXEC_STATE_REQUEST',action,step:'prepared_read'}));
      const stateResponse=dashboard.state;
      console.log(JSON.stringify({
        event: 'EXEC_STATE_RECEIVED',
        action,
        // Website-derived date is authoritative; logged for diagnostics only
        datePresent: typeof stateResponse?.todayDate === 'string',
        calendarStatus: ['WORKING_DAY','HOLIDAY','LEAVE'].includes(stateResponse?.calendarStatus) ? stateResponse.calendarStatus : 'UNKNOWN',
        actionState: ['PUNCH_IN_AVAILABLE','PUNCH_OUT_AVAILABLE'].includes(stateResponse?.actionState) ? stateResponse.actionState : 'UNKNOWN'
      }));

      console.log(JSON.stringify({event:'EXEC_DATE_VALIDATION_STARTED',action,source:'website'}));
      if (!stateResponse || !/^\d{4}-\d{2}-\d{2}$/.test(stateResponse.todayDate || '') || (!Number.isFinite(Date.parse(stateResponse.todayDate)) || new Date(stateResponse.todayDate).toISOString().slice(0,10) !== stateResponse.todayDate)) {
        console.log(JSON.stringify({ event: 'EXEC_DATE_INVALID', action }));
        await report(action, 'UNKNOWN_DATE', 'Today\'s attendance date could not be verified.');
        return;
      }

      if (!['WORKING_DAY','HOLIDAY','LEAVE'].includes(stateResponse.calendarStatus)) {
        console.log(JSON.stringify({ event: 'EXEC_CALENDAR_UNAVAILABLE', action, calendarStatus: 'UNKNOWN' }));
        await report(action, 'DASHBOARD_UNAVAILABLE', 'Attendance dashboard data could not be loaded.');
        return;
      }

      websiteDate = stateResponse.todayDate;
      console.log(JSON.stringify({event:'DATE_DERIVED',date:websiteDate}));
      console.log(JSON.stringify({event:'ATTENDANCE_STATE',state:['PUNCH_IN_AVAILABLE','PUNCH_OUT_AVAILABLE'].includes(stateResponse.actionState)?stateResponse.actionState:'UNKNOWN'}));
      if(!action || !expectedState){
        if(stateResponse.calendarStatus==='HOLIDAY')await report(action,'SKIPPED_HOLIDAY','HOLIDAY');
        else if(stateResponse.calendarStatus==='LEAVE')await report(action,'SKIPPED_LEAVE','LEAVE');
        else if(!['PUNCH_IN_AVAILABLE','PUNCH_OUT_AVAILABLE'].includes(stateResponse.actionState))await report(action,'UNKNOWN_STATE','attendance_state_unknown');
        else if(diagnostic){const result:DryRunResult={event:'SCHEDULER_ALARM_NO_ACTION',date:websiteDate,reason:'time_not_matched',dryRun:true};console.log(JSON.stringify(result));diagnostic(result);}
        return;
      }
      const lockKey = `${stateResponse.todayDate}:${action}`;
      console.log(JSON.stringify({ event: 'EXEC_LOCK_CHECK', action }));
      const data = await chrome.storage.local.get(lockKey);

      if (data[lockKey] === 'PENDING') {
        console.log(JSON.stringify({ event: 'EXEC_SKIP', action, reason: 'PENDING_lock' }));
        await report(action, 'UNKNOWN_STATE', 'A previous attendance attempt is uncertain. Verify the dashboard manually; no automatic second click.', stateResponse.todayDate);
        return;
      }
      if (data[lockKey] === 'SUCCESS') {
        console.log(JSON.stringify({ event: 'EXEC_SKIP', action, reason: 'already_done' }));
        await report(action, 'SKIPPED_ALREADY_DONE', `${action} already verified successful today.`);
        return;
      }

      if (stateResponse.calendarStatus === 'HOLIDAY') {
        console.log(JSON.stringify({ event: 'HOLIDAY_DETECTED', action, reason: 'HOLIDAY' }));
        await report(action, 'SKIPPED_HOLIDAY', 'Today is a holiday. No attendance action was performed.');
        return;
      }
      if (stateResponse.calendarStatus === 'LEAVE') {
        console.log(JSON.stringify({ event: 'LEAVE_DETECTED', action, reason: 'LEAVE' }));
        await report(action, 'SKIPPED_LEAVE', 'Today is marked as leave. No attendance action was performed.');
        return;
      }

      // 4. Verify expected state matches actual DOM state
      if (stateResponse.actionState !== expectedState) {
        console.log(JSON.stringify({ event: 'EXEC_STATE_MISMATCH', action, expected: expectedState, actual: ['PUNCH_IN_AVAILABLE','PUNCH_OUT_AVAILABLE'].includes(stateResponse.actionState) ? stateResponse.actionState : 'UNKNOWN' }));
        await report(action, 'UNKNOWN_STATE', 'Attendance could not be verified.');
        return;
      }

      if (diagnostic) {
        // Isolated diagnostic lock: never write or reserve a real attendance lock.
        if (this.dryRunLocks.has(lockKey)) {
          await report(action,'UNKNOWN_STATE','diagnostic_already_running',websiteDate);
          return;
        }
        this.dryRunLocks.add(lockKey);
        try {
          console.log(JSON.stringify({event:'EXEC_LOCK_SET',action,lockValue:'DRY_RUN',dryRun:true}));
          const result: DryRunResult = {event:'SCHEDULER_DRY_RUN_ACTION_READY',action,date:websiteDate,reason:'diagnostic_only',dryRun:true};
          console.log(JSON.stringify(result)); diagnostic(result);
        } finally {this.dryRunLocks.delete(lockKey);}
        return; // Hard boundary: no writes, PERFORM_ACTION, verification or notifications.
      }

      // Preparation/reads can cross a minute boundary; never execute a late action.
      const currentSettings=await StorageManager.getSettings();
      if(!currentSettings.automationEnabled || this.scheduledDecision(currentSettings).actionType!==action){
        console.log(JSON.stringify({event:'MISSED_SCHEDULE_WINDOW',action,reason:'schedule_changed_or_preparation_exceeded_window'}));
        return;
      }
      console.log(JSON.stringify({event:'ACTION_DECISION',action,date:websiteDate}));
      await chrome.storage.local.set({ [lockKey]: 'PENDING' });
      console.log(JSON.stringify({event:'ACTION_LOCK_ACQUIRED',action}));
      console.log(JSON.stringify({ event: 'EXEC_LOCK_SET', action, lockValue: 'PENDING' }));

      console.log(JSON.stringify({event:'ACTION_EXECUTING',action}));
      // 5. Perform Action (simulated DOM click)
      console.log(JSON.stringify({ event: 'EXEC_ACTION_CLICK', action }));
      const actionResponse = await this.sendToTab(tab.id!, { type: 'PERFORM_ACTION', expectedState, expectedDate: stateResponse.todayDate });
      console.log(JSON.stringify({ event: 'EXEC_ACTION_CLICK_RESULT', action, success: actionResponse?.success === true }));
      if (!actionResponse || !actionResponse.success) {
        await report(action, 'ACTION_FAILED', 'Attendance action could not be verified.');
        return;
      }

      // 6. Post-Action Verification Loop (Wait for DOM SPA transition)
      console.log(JSON.stringify({ event: 'EXEC_VERIFY_START', action }));
      const success = await this.verifyActionTransition(action, tab.id!, stateResponse.todayDate);

      console.log(JSON.stringify({event:success?'ACTION_VERIFIED':'ACTION_FAILED',action}));
      if (success) {
        await chrome.storage.local.set({ [lockKey]: 'SUCCESS' });
        await report(action, 'SUCCESS', `${action === 'PUNCH_IN' ? 'Punch In' : 'Punch Out'} successful.`, stateResponse.todayDate);
      } else {
        await report(action, 'ACTION_FAILED', 'Attendance action could not be verified.');
      }

    } catch (err) {
      console.error(JSON.stringify({ event: 'EXEC_EXCEPTION', action, category: 'dashboard_request_failed' }));
      await report(action, 'DASHBOARD_UNAVAILABLE', 'The dashboard could not provide a verified attendance state.');
    }
  }

  private static isActionVerified(action: Action, state: any, expectedDate: string): boolean {
    const postActionState: Record<Action, ExpectedState> = {
      PUNCH_IN: 'PUNCH_OUT_AVAILABLE',
      PUNCH_OUT: 'PUNCH_IN_AVAILABLE'
    };
    return state?.todayDate === expectedDate && state.calendarStatus === 'WORKING_DAY'
      && state.actionState === postActionState[action];
  }

  private static async verifyActionTransition(action: Action, tabId: number, expectedDate: string): Promise<boolean> {
    for (let attempt = 1; attempt <= MAX_VERIFICATION_RETRIES; attempt++) {
      // Diagnostic elapsed time only; attendance date remains website-derived.
      const started = Date.now();
      let stateResponse: any;
      try {
        stateResponse = await this.sendToTab(tabId, { type: 'GET_STATE' }, Math.min(Scheduler._tabTimeoutMs, VERIFICATION_DELAY_MS));
      } catch {
        // A refresh or timed-out read is not evidence of completion.
      }
      const state = stateResponse?.actionState === 'PUNCH_IN_AVAILABLE' || stateResponse?.actionState === 'PUNCH_OUT_AVAILABLE'
        ? stateResponse.actionState : 'UNKNOWN';
      console.log(JSON.stringify({event:'EXEC_VERIFY_ATTEMPT',action,attempt,maxAttempts:MAX_VERIFICATION_RETRIES,state}));
      if (this.isActionVerified(action, stateResponse, expectedDate)) {
        console.log(JSON.stringify({event:'EXEC_VERIFY_RESULT',action,verified:true,attempt}));
        return true;
      }
      if (attempt < MAX_VERIFICATION_RETRIES) {
        const remaining = Math.max(0, Scheduler._verifyDelayMs - (Date.now() - started));
        if (remaining) await new Promise(resolve => setTimeout(resolve, remaining));
      }
    }
    console.log(JSON.stringify({event:'EXEC_VERIFY_RESULT',action,verified:false,attempt:MAX_VERIFICATION_RETRIES}));
    return false;
  }

  public static async ensureAttendanceTab(): Promise<chrome.tabs.Tab | undefined> {
    const settings=await StorageManager.getSettings();
    if(!settings.automationEnabled)return undefined;
    const result=await Dashboard.prepare();
    return result.status==='DASHBOARD_READY'?result.tab:undefined;
  }

  private static async notifyAndLog(action: 'PUNCH_IN' | 'PUNCH_OUT', status: StatusType, reason: string, date?: string) {
    try { const {Logger}=await import('../shared/logger'); await Logger.log(action,status,reason,date); }
    catch { console.warn(JSON.stringify({event:'attendance_log',status:'FAILED'})); }
    const notifyType = status === 'SUCCESS'
      ? (action === 'PUNCH_IN' ? 'PUNCH_IN_SUCCESS' : 'PUNCH_OUT_SUCCESS')
      : status === 'FAILED' ? 'ACTION_FAILED' : status;
    console.log(JSON.stringify({event:'attendance_notify',action,status:notifyType,dispatch:'started'}));
    try {
      if(status==='SUCCESS') await NotificationService.notifySuccess(reason,action==='PUNCH_IN',date);
      else if(status==='SKIPPED_HOLIDAY'||status==='SKIPPED_LEAVE'||status==='SKIPPED_ALREADY_DONE') await NotificationService.notifySkipped(status,reason,date);
      else await NotificationService.notifyFailure(status==='FAILED'?'ACTION_FAILED':status as any,reason,date);
      console.log(JSON.stringify({event:'attendance_notify',action,status:notifyType,dispatch:'completed'}));
    } catch {
      console.warn(JSON.stringify({event:'attendance_notify',action,status:notifyType,dispatch:'observer_failed'}));
    }
  }
}
