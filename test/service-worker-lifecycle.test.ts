/// <reference types="node" />
import fs from 'node:fs';
import ts from 'typescript';

// Execute the actual entry point with mocked Chrome boundaries, not copied handlers.
const source = ts.transpileModule(fs.readFileSync('src/background/service-worker.ts','utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText;
let api:any, scheduler:any, logger:any, alarmListener:any, messageListener:any, installed:any, startup:any;
async function flush(){for(let i=0;i<8;i++)await Promise.resolve();}
function load(){
  new Function('require','exports','chrome','console',source)(
    (id:string)=>id==='./scheduler'?{Scheduler:scheduler}:id==='./notification-service'?{NotificationService:{sendDiagnostic:jest.fn()}}:{PushClient:{validateToken:jest.fn().mockResolvedValue(undefined)}},
    {},api,logger
  );
}
beforeEach(()=>{
  logger={log:jest.fn(),error:jest.fn()};
  scheduler={dryRun:jest.fn().mockResolvedValue({event:'SCHEDULER_ALARM_NO_ACTION',reason:'time_not_matched',dryRun:true}),setupAlarms:jest.fn().mockResolvedValue(undefined),ensureAttendanceTab:jest.fn().mockResolvedValue(undefined),onAlarm:jest.fn().mockResolvedValue(undefined)};
  api={storage:{local:{setAccessLevel:jest.fn().mockResolvedValue(undefined)}},alarms:{get:jest.fn().mockResolvedValue({name:'check-attendance',periodInMinutes:1}),onAlarm:{addListener:jest.fn(fn=>alarmListener=fn)}},runtime:{id:'test-extension',getURL:(p:string)=>'chrome-extension://test-extension/'+p,onInstalled:{addListener:jest.fn(fn=>installed=fn)},onStartup:{addListener:jest.fn(fn=>startup=fn)},onMessage:{addListener:jest.fn(fn=>messageListener=fn)}}};
});
it('registers exactly once synchronously before initialization starts',()=>{
  scheduler.setupAlarms.mockImplementation(()=>{expect(api.alarms.onAlarm.addListener).toHaveBeenCalledTimes(1);return new Promise(()=>{});});
  load();expect(api.alarms.onAlarm.addListener).toHaveBeenCalledTimes(1);
});
it('installation, startup and schedule updates never register duplicate listeners',async()=>{
  load();installed({reason:'update'});startup();
  for(let i=0;i<3;i++)messageListener({type:'SCHEDULE_UPDATED'},{id:api.runtime.id},jest.fn());
  await flush();expect(api.alarms.onAlarm.addListener).toHaveBeenCalledTimes(1);
});
it('logs exact ALARM_FIRED prefix and fields before scheduler dispatch',async()=>{
  load();logger.log.mockClear();
  const alarm={name:'check-attendance',scheduledTime:12345,periodInMinutes:1};
  scheduler.onAlarm.mockImplementation((received:any)=>{
    expect(received).toBe(alarm);
    expect(logger.log.mock.calls[0][0]).toBe('[Attendance Assistant] ALARM_FIRED');
    expect(JSON.parse(logger.log.mock.calls[0][1])).toEqual(expect.objectContaining({name:alarm.name,scheduledTime:12345,periodInMinutes:1,epoch:expect.any(Number),ts:expect.any(String)}));
    return Promise.resolve();
  });
  alarmListener(alarm);await flush();expect(scheduler.onAlarm).toHaveBeenCalledTimes(1);
});
it.each(['throw','reject'])('reports %s without leaking exception text',async mode=>{
  load();scheduler.onAlarm.mockImplementation(()=>{if(mode==='throw')throw Error('private-test-sentinel');return Promise.reject(Error('private-test-sentinel'));});
  alarmListener({name:'check-attendance'});await flush();
  expect(JSON.stringify(logger.error.mock.calls)).toContain('alarm_dispatch');
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain('private-test-sentinel');
});
it('synchronous startup failure cannot prevent alarm registration or other initialization',async()=>{
  api.storage.local.setAccessLevel.mockImplementation(()=>{throw Error('private-test-sentinel');});load();await flush();
  expect(api.alarms.onAlarm.addListener).toHaveBeenCalledTimes(1);expect(scheduler.setupAlarms).toHaveBeenCalled();
  expect(JSON.stringify(logger.error.mock.calls)).toContain('storage_access');
});
it('real DEBUG_ALARM_STATUS handler reads alarm only and never dispatches attendance',async()=>{
  load();await flush();jest.clearAllMocks();const reply=jest.fn();
  expect(messageListener({type:'DEBUG_ALARM_STATUS'},{id:api.runtime.id},reply)).toBe(true);await flush();
  expect(api.alarms.get).toHaveBeenCalledWith('check-attendance');
  expect(reply).toHaveBeenCalledWith({alarm:{name:'check-attendance',periodInMinutes:1},ts:expect.any(String)});
  expect(scheduler.onAlarm).not.toHaveBeenCalled();expect(scheduler.setupAlarms).not.toHaveBeenCalled();expect(scheduler.ensureAttendanceTab).not.toHaveBeenCalled();
});
it('diagnostic handles missing alarm and read failure without execution',async()=>{
  load();const reply=jest.fn();api.alarms.get.mockResolvedValue(undefined);
  messageListener({type:'DEBUG_ALARM_STATUS'},{id:api.runtime.id},reply);await flush();expect(reply).toHaveBeenLastCalledWith({alarm:null,ts:expect.any(String)});
  api.alarms.get.mockRejectedValue(Error('private-test-sentinel'));
  messageListener({type:'DEBUG_ALARM_STATUS'},{id:api.runtime.id},reply);await flush();expect(reply).toHaveBeenLastCalledWith({alarm:null,error:'alarms.get failed'});expect(scheduler.onAlarm).not.toHaveBeenCalled();
});
it.each([{id:'other-extension'},{id:'test-extension',tab:{id:1}}])('rejects untrusted diagnostic sender',async sender=>{
  load();const reply=jest.fn();expect(messageListener({type:'DEBUG_ALARM_STATUS'},sender,reply)).toBe(false);await flush();expect(api.alarms.get).not.toHaveBeenCalled();expect(reply).not.toHaveBeenCalled();
});

it('TEST_SCHEDULER_ACTION dispatches only the dry-run method and returns its result',async()=>{
  load();await flush();jest.clearAllMocks();const reply=jest.fn();
  expect(messageListener({type:'TEST_SCHEDULER_ACTION',action:'PUNCH_IN',dryRun:false},{id:api.runtime.id},reply)).toBe(true);
  await flush();expect(scheduler.dryRun).toHaveBeenCalledWith();expect(scheduler.onAlarm).not.toHaveBeenCalled();
  expect(reply).toHaveBeenCalledWith({success:true,result:{event:'SCHEDULER_ALARM_NO_ACTION',reason:'time_not_matched',dryRun:true}});
});
it('untrusted callers cannot invoke the dry run',()=>{
  load();messageListener({type:'TEST_SCHEDULER_ACTION'},{id:api.runtime.id,tab:{id:1}},jest.fn());expect(scheduler.dryRun).not.toHaveBeenCalled();
});
