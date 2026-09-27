import {Scheduler} from '../src/background/scheduler';
import {NotificationService} from '../src/background/notification-service';
import {AttendanceDetector} from '../src/content/attendance-detector';
jest.mock('../src/background/notification-service',()=>({NotificationService:{notifySuccess:jest.fn(),notifyFailure:jest.fn(),notifySkipped:jest.fn()}}));
const DAY='2026-09-25'; // Deliberately different from local diagnostic date.
let data:any,state:any,api:any,click:jest.SpyInstance;
beforeEach(()=>{
  jest.useFakeTimers().setSystemTime(new Date(2026,8,26,9,0));
  data={settings:{automationEnabled:true,punchInTime:'09:00',punchOutTime:'17:00'}};
  state={todayDate:DAY,calendarStatus:'WORKING_DAY',actionState:'PUNCH_IN_AVAILABLE'};
  document.body.innerHTML='<button>Punch In</button>';
  click=jest.spyOn(HTMLElement.prototype,'click');
  api={storage:{local:{get:jest.fn(async(key:string)=>({[key]:data[key]})),set:jest.fn(async(p:any)=>Object.assign(data,p)),remove:jest.fn()}},tabs:{query:jest.fn().mockResolvedValue([{id:1,url:'https://attendance.example.com/dashboard'}]),create:jest.fn(),sendMessage:jest.fn(async(_id:number,msg:any)=>{
    if(msg.type==='PERFORM_ACTION')return {success:AttendanceDetector.performAction(msg.expectedState)};
    return state;
  })}};
  (globalThis as any).chrome=api;
  jest.spyOn(console,'log').mockImplementation(()=>{});jest.spyOn(console,'error').mockImplementation(()=>{});
  jest.clearAllMocks();
});
afterEach(()=>{
  expect(api.tabs.sendMessage.mock.calls.every(([,msg]:any)=>msg.type==='GET_STATE')).toBe(true);
  expect(click).not.toHaveBeenCalled();
  expect(api.storage.local.set.mock.calls.every(([patch]:any)=>Object.keys(patch).every(k=>k==='dashboardStatus'))).toBe(true);expect(api.storage.local.remove).not.toHaveBeenCalled();
  expect(NotificationService.notifySuccess).not.toHaveBeenCalled();expect(NotificationService.notifyFailure).not.toHaveBeenCalled();expect(NotificationService.notifySkipped).not.toHaveBeenCalled();
  jest.restoreAllMocks();jest.useRealTimers();
});
it.each([['PUNCH_IN',9,'PUNCH_IN_AVAILABLE'],['PUNCH_OUT',17,'PUNCH_OUT_AVAILABLE']])('matching %s uses website date and reaches guarded action branch',async(action,hour,actionState)=>{
  jest.setSystemTime(new Date(2026,8,26,hour as number,0));state.actionState=actionState;
  const result=await Scheduler.dryRun();
  expect(result).toEqual({event:'SCHEDULER_DRY_RUN_ACTION_READY',action,date:DAY,reason:'diagnostic_only',dryRun:true});
  expect(api.storage.local.get).toHaveBeenCalledWith(`${DAY}:${action}`);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"lockValue":"DRY_RUN"'));
  expect(data.settings).toEqual({automationEnabled:true,punchInTime:'09:00',punchOutTime:'17:00'});
});
it.each([['HOLIDAY','SKIPPED_HOLIDAY'],['LEAVE','SKIPPED_LEAVE']])('%s uses existing skip decision',async(calendarStatus,event)=>{
  state.calendarStatus=calendarStatus;expect(await Scheduler.dryRun()).toEqual(expect.objectContaining({event,date:DAY}));
});
it.each([['SUCCESS','SKIPPED_ALREADY_DONE'],['PENDING','UNKNOWN_STATE']])('existing %s lock is respected and untouched',async(lock,event)=>{
  data[`${DAY}:PUNCH_IN`]=lock;expect((await Scheduler.dryRun()).event).toBe(event);expect(data[`${DAY}:PUNCH_IN`]).toBe(lock);
});
it.each([undefined,'not-a-date','2026-02-30'])('invalid website date %s never falls back to local date',async todayDate=>{
  state.todayDate=todayDate;expect((await Scheduler.dryRun()).event).toBe('UNKNOWN_DATE');
});
it('unknown attendance state prevents readiness',async()=>{state.actionState='UNKNOWN';expect((await Scheduler.dryRun()).event).toBe('UNKNOWN_STATE');});
it('unknown calendar prevents readiness',async()=>{state.calendarStatus='UNKNOWN';expect((await Scheduler.dryRun()).event).toBe('DASHBOARD_UNAVAILABLE');});
it('nonmatching time reads state but does not force an action or change schedule',async()=>{
  jest.setSystemTime(new Date(2026,8,26,12,0));expect((await Scheduler.dryRun()).reason).toBe('time_not_matched');expect(api.tabs.sendMessage).toHaveBeenCalledWith(1,{type:'GET_STATE'});
});
it('disabled automation stays disabled',async()=>{data.settings.automationEnabled=false;expect((await Scheduler.dryRun()).reason).toBe('automation_disabled');expect(api.tabs.query).not.toHaveBeenCalled();});
it('failed dashboard creation is reported without attendance',async()=>{api.tabs.query.mockResolvedValue([]);expect((await Scheduler.dryRun()).event).toBe('WEBSITE_UNAVAILABLE');});
it('read failure is returned safely',async()=>{api.tabs.sendMessage.mockRejectedValue(Error('private-sentinel'));const promise=Scheduler.dryRun();await jest.runAllTimersAsync();const result=await promise;expect(result.event).toBe('DASHBOARD_UNAVAILABLE');expect(JSON.stringify(result)).not.toContain('private-sentinel');});
it('repeated dry runs release isolated locks and never poison real duplicate state',async()=>{for(let i=0;i<3;i++)expect((await Scheduler.dryRun()).event).toBe('SCHEDULER_DRY_RUN_ACTION_READY');expect(data[`${DAY}:PUNCH_IN`]).toBeUndefined();});
it('shares the real execution pre-check function with diagnostic callback',async()=>{
  const spy=jest.spyOn(Scheduler as any,'executeAction');await Scheduler.dryRun();expect(spy).toHaveBeenCalledWith('PUNCH_IN','PUNCH_IN_AVAILABLE',expect.any(Function),expect.objectContaining({status:'DASHBOARD_READY'}));
});
