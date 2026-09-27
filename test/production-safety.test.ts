import {Scheduler} from '../src/background/scheduler';
import {StorageManager} from '../src/shared/storage';
import {NotificationService} from '../src/background/notification-service';
import {PushClient} from '../src/shared/push-client';
import {AttendanceDetector} from '../src/content/attendance-detector';
import {CalendarDetector} from '../src/content/calendar-detector';
jest.mock('../src/shared/push-client');
const DAY='2026-09-21';
let data:Record<string,any>;
let api:any;
let log:jest.SpyInstance;
beforeEach(()=>{
  jest.useFakeTimers().setSystemTime(new Date(2026,8,21,9,0));
  data={settings:{automationEnabled:true,punchInTime:'09:00',punchOutTime:'17:00'}};
  api={storage:{local:{get:jest.fn(async(key:any)=>typeof key==='string'?{[key]:data[key]}:data),set:jest.fn(async(patch:any)=>{Object.assign(data,patch);})}},alarms:{get:jest.fn(),clear:jest.fn(),create:jest.fn()},notifications:{create:jest.fn().mockResolvedValue(undefined)},tabs:{query:jest.fn().mockResolvedValue([{id:1,url:'https://attendance.example.com/dashboard'}]),create:jest.fn(),sendMessage:jest.fn()},runtime:{getURL:(p:string)=>p}};
  (globalThis as any).chrome=api;
  (PushClient.sendNotification as jest.Mock).mockReset().mockResolvedValue(undefined);
  log=jest.spyOn(console,'log').mockImplementation(()=>{});jest.spyOn(console,'warn').mockImplementation(()=>{});
  let clicked=false;
  api.tabs.sendMessage.mockImplementation(async(_id:any,msg:any)=>{
    if(msg.type==='PERFORM_ACTION'){clicked=true;return {success:true};}
    return {todayDate:DAY,calendarStatus:'WORKING_DAY',actionState:clicked?'PUNCH_OUT_AVAILABLE':'PUNCH_IN_AVAILABLE'};
  });
});
afterEach(()=>{jest.useRealTimers();jest.restoreAllMocks();});
async function alarm(){const p=Scheduler.onAlarm({name:'check-attendance'} as any);await jest.runAllTimersAsync();await p;}

it('Today Holiday badge prevents scheduled action and lock writes and sends Holiday skip',async()=>{
  document.body.innerHTML='<div><h3>Today — Sunday, September 27</h3><div class="bg-status-holiday/10">Holiday</div></div><h2>September 2026</h2><button><span>1</span></button><button><span>27</span></button><button id="punch">Punch In</button>';
  const click=jest.spyOn(document.getElementById('punch')!,'click');
  const day=CalendarDetector.detectDay();
  api.tabs.sendMessage.mockResolvedValue({todayDate:day.date,calendarStatus:day.status,actionState:AttendanceDetector.detectState()});
  await alarm();
  expect(click).not.toHaveBeenCalled();
  expect(api.tabs.sendMessage.mock.calls.some(([,message]:any)=>message.type==='PERFORM_ACTION')).toBe(false);
  expect(api.storage.local.set.mock.calls.some(([patch]:any)=>Object.keys(patch).some(key=>/^\d{4}-\d{2}-\d{2}:PUNCH_/.test(key)))).toBe(false);
  expect(data.logs[0].status).toBe('SKIPPED_HOLIDAY');
  expect(PushClient.sendNotification).toHaveBeenCalledWith(expect.objectContaining({type:'SKIPPED_HOLIDAY',date:'2026-09-27'}));
});

describe.each(['PUNCH_IN','PUNCH_OUT'] as const)('bounded %s verification',(action)=>{
  const beforeState=action==='PUNCH_IN'?'PUNCH_IN_AVAILABLE':'PUNCH_OUT_AVAILABLE';
  const afterState=action==='PUNCH_IN'?'PUNCH_OUT_AVAILABLE':'PUNCH_IN_AVAILABLE';
  const label=action==='PUNCH_IN'?'Punch In':'Punch Out';
  const afterLabel=action==='PUNCH_IN'?'Punch Out':'Punch In';
  function prepare(completeOn:number, hung=false){
    jest.setSystemTime(new Date(2026,8,21,action==='PUNCH_IN'?9:17,0));
    document.body.innerHTML=`<button id="punch">${label}</button>`;
    const button=document.getElementById('punch')!;
    const click=jest.spyOn(button,'click');
    let clicked=false, reads=0, clickedAt=0;
    const readTimes:number[]=[];
    api.tabs.sendMessage.mockImplementation(async(_id:any,msg:any)=>{
      if(msg.type==='PERFORM_ACTION'){
        clicked=AttendanceDetector.performAction(msg.expectedState);
        clickedAt=Date.now();return {success:clicked};
      }
      expect(msg.type).toBe('GET_STATE');
      if(clicked){
        reads++;readTimes.push(Date.now()-clickedAt);
        if(hung)return new Promise(()=>{});
        if(reads===completeOn)button.textContent=afterLabel;
      }
      return {todayDate:DAY,calendarStatus:'WORKING_DAY',actionState:AttendanceDetector.detectState()};
    });
    return {click,readTimes};
  }
  function events(){return log.mock.calls.flatMap(([value])=>{try{return [JSON.parse(value)];}catch{return [];}});}
  function oneClick(click:jest.SpyInstance){
    expect(click).toHaveBeenCalledTimes(1);
    expect(api.tabs.sendMessage.mock.calls.filter(([,m]:any)=>m.type==='PERFORM_ACTION')).toHaveLength(1);
    expect(api.storage.local.set.mock.calls.filter(([patch]:any)=>patch[`${DAY}:${action}`]==='PENDING')).toHaveLength(1);
  }
  it.each([1,3,10])('verifies on attempt %i with read-only retries and one click',async attempt=>{
    const {click,readTimes}=prepare(attempt);await alarm();
    expect(readTimes).toEqual(Array.from({length:attempt},(_,i)=>i*1000));
    expect(events().filter(e=>e.event==='EXEC_VERIFY_ATTEMPT')).toEqual(Array.from({length:attempt},(_,i)=>({event:'EXEC_VERIFY_ATTEMPT',action,attempt:i+1,maxAttempts:10,state:i+1===attempt?afterState:beforeState})));
    expect(events().filter(e=>e.event==='EXEC_VERIFY_RESULT')).toEqual([{event:'EXEC_VERIFY_RESULT',action,verified:true,attempt}]);
    oneClick(click);
    expect(data[`${DAY}:${action}`]).toBe('SUCCESS');
    expect(data.logs[0].status).toBe('SUCCESS');
    expect(PushClient.sendNotification).toHaveBeenCalledTimes(1);
    expect(PushClient.sendNotification).toHaveBeenCalledWith(expect.objectContaining({type:`${action}_SUCCESS`,message:`${label} successful.`}));
    expect(data.logs.some((entry:any)=>entry.status==='ACTION_FAILED')).toBe(false);
  });
  it.each([false,true])('fails only after ten unsuccessful reads (hung=%s)',async hung=>{
    const {click,readTimes}=prepare(11,hung);await alarm();
    expect(readTimes).toEqual(Array.from({length:10},(_,i)=>i*1000));
    oneClick(click);
    expect(events().filter(e=>e.event==='EXEC_VERIFY_ATTEMPT')).toHaveLength(10);
    expect(events().filter(e=>e.event==='EXEC_VERIFY_RESULT')).toEqual([{event:'EXEC_VERIFY_RESULT',action,verified:false,attempt:10}]);
    expect(data[`${DAY}:${action}`]).toBe('PENDING');
    expect(data.logs[0].status).toBe('ACTION_FAILED');
    expect(PushClient.sendNotification).toHaveBeenCalledTimes(1);
    expect(PushClient.sendNotification).toHaveBeenCalledWith(expect.objectContaining({type:'ACTION_FAILED'}));
  });
  it.each(['missing','disabled'])('%s post-click button never proves action completion',async mode=>{
    const {click}=prepare(11);
    const button=document.getElementById('punch') as HTMLButtonElement;
    button.addEventListener('click',()=>{
      if(mode==='missing')button.remove();
      else {button.textContent=afterLabel;button.disabled=true;}
    });
    await alarm();oneClick(click);
    expect(events().filter(e=>e.event==='EXEC_VERIFY_ATTEMPT')).toHaveLength(10);
    expect(events().filter(e=>e.event==='EXEC_VERIFY_ATTEMPT').every(e=>e.state==='UNKNOWN')).toBe(true);
    expect(data[`${DAY}:${action}`]).toBe('PENDING');
    expect(data.logs[0].status).toBe('ACTION_FAILED');
  });
  it('concurrent alarms and a later alarm cannot repeat the verified click',async()=>{
    const {click}=prepare(3);
    const first=Scheduler.onAlarm({name:'check-attendance'} as any);
    const concurrent=Scheduler.onAlarm({name:'check-attendance'} as any);
    await jest.runAllTimersAsync();await Promise.all([first,concurrent]);
    oneClick(click);
    expect(data[`${DAY}:${action}`]).toBe('SUCCESS');
    await alarm();oneClick(click);
  });
  it.each([undefined,'UNKNOWN','PAGE_LOADING'])('invalid response state %s cannot verify completion',async actionState=>{
    const {click}=prepare(11);
    const original=api.tabs.sendMessage.getMockImplementation();
    let clicked=false;
    api.tabs.sendMessage.mockImplementation(async(id:any,msg:any)=>{
      const response=await original(id,msg);
      if(msg.type==='PERFORM_ACTION')clicked=true;
      else if(clicked)response.actionState=actionState;
      return response;
    });
    await alarm();oneClick(click);
    expect(data[`${DAY}:${action}`]).toBe('PENDING');
    expect(data.logs[0].status).toBe('ACTION_FAILED');
    expect(events().filter(e=>e.event==='EXEC_VERIFY_ATTEMPT')).toHaveLength(10);
  });
  it('notification rejection cannot undo verified attendance success',async()=>{
    const {click}=prepare(3);
    (PushClient.sendNotification as jest.Mock).mockRejectedValue(Error('offline'));
    await alarm();oneClick(click);
    expect(data[`${DAY}:${action}`]).toBe('SUCCESS');
    expect(data.logs.map((entry:any)=>entry.status)).toEqual(['SUCCESS']);
    expect(PushClient.sendNotification).toHaveBeenCalledTimes(1);
    expect(PushClient.sendNotification).toHaveBeenCalledWith(expect.objectContaining({type:`${action}_SUCCESS`}));
  });
});
it('verified punch-in remains SUCCESS when phone and desktop notification fail',async()=>{
  (PushClient.sendNotification as jest.Mock).mockRejectedValue(Error('network'));
  api.notifications.create.mockRejectedValue(Error('desktop'));
  await alarm();expect(data[`${DAY}:PUNCH_IN`]).toBe('SUCCESS');expect(data.logs[0].status).toBe('SUCCESS');
  expect(data.logs.some((x:any)=>x.status==='ACTION_FAILED')).toBe(false);
});
it('Punch Out needs verified reverse transition with unchanged date',async()=>{
  jest.setSystemTime(new Date(2026,8,21,17,0));let clicked=false;
  api.tabs.sendMessage.mockImplementation(async(_id:any,msg:any)=>{if(msg.type==='PERFORM_ACTION'){clicked=true;return {success:true};}return {todayDate:DAY,calendarStatus:'WORKING_DAY',actionState:clicked?'PUNCH_IN_AVAILABLE':'PUNCH_OUT_AVAILABLE'};});
  await alarm();expect(data[`${DAY}:PUNCH_OUT`]).toBe('SUCCESS');expect(PushClient.sendNotification).toHaveBeenCalledWith(expect.objectContaining({type:'PUNCH_OUT_SUCCESS',date:DAY}));
});
it.each(['UNKNOWN','PUNCH_IN_AVAILABLE'])('state %s does not falsely verify success',async state=>{
  let clicked=false;api.tabs.sendMessage.mockImplementation(async(_id:any,msg:any)=>{if(msg.type==='PERFORM_ACTION'){clicked=true;return {success:true};}return {todayDate:DAY,calendarStatus:'WORKING_DAY',actionState:clicked?state:'PUNCH_IN_AVAILABLE'};});
  await alarm();expect(data[`${DAY}:PUNCH_IN`]).toBe('PENDING');expect(data.logs[0].status).toBe('ACTION_FAILED');
});
it('date changing after click prevents success',async()=>{
  let clicked=false;api.tabs.sendMessage.mockImplementation(async(_id:any,msg:any)=>{if(msg.type==='PERFORM_ACTION'){clicked=true;return {success:true};}return {todayDate:clicked?'2026-09-22':DAY,calendarStatus:'WORKING_DAY',actionState:clicked?'PUNCH_OUT_AVAILABLE':'PUNCH_IN_AVAILABLE'};});
  await alarm();expect(data[`${DAY}:PUNCH_IN`]).toBe('PENDING');
});
it('overlapping duplicate alarms click only once',async()=>{
  const a=Scheduler.onAlarm({name:'check-attendance'} as any),b=Scheduler.onAlarm({name:'check-attendance'} as any);await jest.runAllTimersAsync();await Promise.all([a,b]);
  expect(api.tabs.sendMessage.mock.calls.filter(([,m]:any)=>m.type==='PERFORM_ACTION')).toHaveLength(1);
});
it('persisted uncertain attempt survives restart and blocks another click',async()=>{
  data[`${DAY}:PUNCH_IN`]='PENDING';await alarm();expect(api.tabs.sendMessage.mock.calls.some(([,m]:any)=>m.type==='PERFORM_ACTION')).toBe(false);expect(data.logs[0].status).toBe('UNKNOWN_STATE');
});
it('persisted success survives restart and blocks another click',async()=>{data[`${DAY}:PUNCH_IN`]='SUCCESS';await alarm();expect(api.tabs.sendMessage.mock.calls.some(([,m]:any)=>m.type==='PERFORM_ACTION')).toBe(false);expect(data.logs[0].status).toBe('SKIPPED_ALREADY_DONE');});
it.each(['HOLIDAY','LEAVE'])('%s never clicks and emits only meaningful event',async calendarStatus=>{api.tabs.sendMessage.mockResolvedValue({todayDate:DAY,calendarStatus,actionState:'PUNCH_IN_AVAILABLE'});await alarm();expect(api.tabs.sendMessage).toHaveBeenCalledTimes(1);expect(PushClient.sendNotification).toHaveBeenCalledWith(expect.objectContaining({type:`SKIPPED_${calendarStatus}`}));});
it('tab creation failure emits WEBSITE_UNAVAILABLE',async()=>{api.tabs.query.mockResolvedValue([]);api.tabs.create.mockRejectedValue(Error('offline'));await alarm();expect(data.logs[0].status).toBe('WEBSITE_UNAVAILABLE');});
it('unresponsive existing content script emits DASHBOARD_UNAVAILABLE',async()=>{api.tabs.sendMessage.mockRejectedValue(Error('no receiver'));await alarm();expect(data.logs[0].status).toBe('DASHBOARD_UNAVAILABLE');});
it('routine alarms never send notifications',async()=>{jest.setSystemTime(new Date(2026,8,21,10,0));await alarm();expect(PushClient.sendNotification).not.toHaveBeenCalled();});
it('existing alarm remains, missing alarm is recreated, disable clears only its own alarm',async()=>{
  api.alarms.get.mockResolvedValue({name:'check-attendance'});await Scheduler.setupAlarms();expect(api.alarms.create).not.toHaveBeenCalled();
  api.alarms.get.mockResolvedValue(undefined);await Scheduler.setupAlarms();expect(api.alarms.create).toHaveBeenCalledWith('check-attendance',{periodInMinutes:1});
  data.settings.automationEnabled=false;await Scheduler.setupAlarms();expect(api.alarms.clear).toHaveBeenCalledWith('check-attendance');
});
it('desktop event id survives restart to suppress duplicate desktop alerts',async()=>{await NotificationService.notifySuccess('Done',true,DAY);await NotificationService.notifySuccess('Done',true,DAY);expect(api.notifications.create).toHaveBeenCalledTimes(1);});
it('authoritative DOM fixture provides holiday/date and normal click transition',()=>{
  document.body.innerHTML='<h3>Today — Monday, September 21</h3><h2>September 2026</h2><button><span>1</span></button><button><span>21</span></button><button id="punch">Punch In</button>';
  expect(CalendarDetector.getTodayFromDashboard()).toBe(DAY);expect(CalendarDetector.detectDayStatus()).toBe('WORKING_DAY');
  document.getElementById('punch')!.addEventListener('click',()=>document.getElementById('punch')!.textContent='Punch Out');
  expect(AttendanceDetector.performAction('PUNCH_IN_AVAILABLE')).toBe(true);expect(AttendanceDetector.detectState()).toBe('PUNCH_OUT_AVAILABLE');
});
it.each(['hidden','style="display:none"','style="visibility:hidden"','disabled'])('invisible/disabled %s button cannot be clicked',attr=>{document.body.innerHTML=`<button ${attr}>Punch In</button>`;expect(AttendanceDetector.performAction('PUNCH_IN_AVAILABLE')).toBe(false);});

it('CSS-hidden ancestor prevents attendance clicks',()=>{
  document.body.innerHTML='<div style="display:none"><button>Punch In</button></div>';
  expect(AttendanceDetector.performAction('PUNCH_IN_AVAILABLE')).toBe(false);
});

it('hung dashboard message times out without an attendance click',async()=>{
  api.tabs.sendMessage.mockImplementation(()=>new Promise(()=>{}));
  await alarm();
  expect(data.logs[0].status).toBe('DASHBOARD_UNAVAILABLE');
  expect(api.tabs.sendMessage.mock.calls.some(([,m]:any)=>m.type==='PERFORM_ACTION')).toBe(false);
});
it('observed missed schedule is recorded without late attendance',async()=>{
  data.schedulerLastCheck={epoch:new Date(2026,8,21,8,59).getTime(),schedule:'09:00/17:00'};
  jest.setSystemTime(new Date(2026,8,21,9,2));await alarm();
  expect(data.lastSchedulerDiagnostic.event).toBe('MISSED_SCHEDULE_WINDOW');
  expect(api.tabs.sendMessage.mock.calls.some(([,m]:any)=>m.type==='PERFORM_ACTION')).toBe(false);
});
it('readiness delay crossing scheduled minute cannot cause a late click',async()=>{
  jest.setSystemTime(new Date(2026,8,21,9,0,59));
  api.tabs.sendMessage.mockResolvedValueOnce({readiness:'PAGE_LOADING'}).mockImplementationOnce(async()=>{
    jest.setSystemTime(new Date(2026,8,21,9,1));return {todayDate:DAY,calendarStatus:'WORKING_DAY',actionState:'PUNCH_IN_AVAILABLE'};
  });
  await alarm();expect(api.tabs.sendMessage.mock.calls.some(([,m]:any)=>m.type==='PERFORM_ACTION')).toBe(false);
});

it('attendance log keeps the website date even when local date differs',async()=>{
  const actual='2026-09-20';let clicked=false;
  api.tabs.sendMessage.mockImplementation(async(_id:any,msg:any)=>{if(msg.type==='PERFORM_ACTION'){clicked=true;return {success:true};}return {todayDate:actual,calendarStatus:'WORKING_DAY',actionState:clicked?'PUNCH_OUT_AVAILABLE':'PUNCH_IN_AVAILABLE'};});
  await alarm();expect(data.logs[0].date).toBe(actual);expect(data[`${actual}:PUNCH_IN`]).toBe('SUCCESS');
});
