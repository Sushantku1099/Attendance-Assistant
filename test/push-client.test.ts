import { PushClient } from '../src/shared/push-client';
import { NotificationEvent } from '../src/shared/types';
const event:NotificationEvent={eventId:'2026-09-21:PUNCH_IN_SUCCESS',type:'PUNCH_IN_SUCCESS',date:'2026-09-21',message:'Punch In completed.'};
const token='fake-test-token-only';
const local={get:jest.fn(),set:jest.fn(),remove:jest.fn()};
const notifications={create:jest.fn()};
let log:jest.SpyInstance;
const response=(status:number,body:any={success:status===200},retryAfter='')=>({ok:status===200,status,json:async()=>body,headers:{get:()=>retryAfter}});
beforeEach(()=>{
  jest.useFakeTimers();jest.clearAllMocks();(globalThis as any).chrome={storage:{local},notifications,runtime:{getURL:(p:string)=>p}};
  globalThis.fetch=jest.fn();local.get.mockResolvedValue({extensionToken:token});local.set.mockResolvedValue(undefined);local.remove.mockResolvedValue(undefined);
  notifications.create.mockResolvedValue('id');
  log=jest.spyOn(console,'log').mockImplementation(()=>{});
});
afterEach(()=>{jest.useRealTimers();jest.restoreAllMocks();});
async function send(){const p=PushClient.sendNotification(event);await jest.runAllTimersAsync();await expect(p).resolves.toBeUndefined();}
it('no token means no network request',async()=>{local.get.mockResolvedValue({});await send();expect(fetch).not.toHaveBeenCalled();});
it('pending unlink pauses notifications',async()=>{local.get.mockResolvedValue({extensionToken:token,phoneUnlinkPending:true});await send();expect(fetch).not.toHaveBeenCalled();});
it('200 acknowledged without leaking token',async()=>{
  (fetch as jest.Mock).mockResolvedValue(response(200));await send();expect(fetch).toHaveBeenCalledTimes(1);
  const [url,options]=(fetch as jest.Mock).mock.calls[0];expect(url).toContain('/notify');expect(options.headers.Authorization).toBe(`Bearer ${token}`);
  expect(JSON.parse(options.body)).toEqual(event);expect(JSON.stringify(log.mock.calls)).not.toContain(token);
  expect(local.set).toHaveBeenCalledWith({lastPhoneNotification:expect.objectContaining({status:'ACCEPTED'})});
});
it.each([400,401,403,404,409,410])('%i is not retried',async status=>{(fetch as jest.Mock).mockResolvedValue(response(status));await send();expect(fetch).toHaveBeenCalledTimes(1);});
it.each([429,500,502,503,504])('%i retries at most once with same eventId',async status=>{
  (fetch as jest.Mock).mockResolvedValue(response(status));await send();expect(fetch).toHaveBeenCalledTimes(2);
  expect((fetch as jest.Mock).mock.calls[0][1].body).toBe((fetch as jest.Mock).mock.calls[1][1].body);
});
it('honors long rate-limit cooldown by ending bounded attempt',async()=>{(fetch as jest.Mock).mockResolvedValue(response(429,{},'60'));await send();expect(fetch).toHaveBeenCalledTimes(1);});
it('does not retry an uncertain upstream delivery',async()=>{(fetch as jest.Mock).mockResolvedValue(response(504,{error:'delivery_uncertain'}));await send();expect(fetch).toHaveBeenCalledTimes(1);});
it('network error is contained and retry bounded',async()=>{(fetch as jest.Mock).mockRejectedValue(new Error(token));await send();expect(fetch).toHaveBeenCalledTimes(2);expect(JSON.stringify(log.mock.calls)).not.toContain(token);});
it('timeout aborts requests and never propagates',async()=>{
  (fetch as jest.Mock).mockImplementation((url,options)=>new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('Timed out','AbortError')))));
  await send();expect(fetch).toHaveBeenCalledTimes(2);expect(local.set).toHaveBeenCalledWith({lastPhoneNotification:expect.objectContaining({status:'FAILED_TIMEOUT'})});
});
it('malformed JSON cannot report success',async()=>{(fetch as jest.Mock).mockResolvedValue({...response(200),json:async()=>{throw Error('JSON');}});await send();expect(fetch).toHaveBeenCalledTimes(1);expect(local.set).toHaveBeenCalledWith({lastPhoneNotification:expect.objectContaining({status:'INVALID_RESPONSE'})});});
it('storage failures never reach attendance caller',async()=>{local.get.mockRejectedValue(Error('offline'));local.set.mockRejectedValue(Error('offline'));await send();expect(fetch).not.toHaveBeenCalled();});
it('temporary failure then success records acceptance',async()=>{(fetch as jest.Mock).mockResolvedValueOnce(response(503)).mockResolvedValueOnce(response(200));await send();expect(local.set).toHaveBeenCalledWith({lastPhoneNotification:expect.objectContaining({status:'ACCEPTED'})});});
it('401 from notify removes stale local token and records AUTH_REQUIRED',async()=>{
  (fetch as jest.Mock).mockResolvedValue(response(401,{error:'unauthorized',message:'Invalid, expired or revoked token.'}));
  await send();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(local.remove).toHaveBeenCalledWith(['extensionToken', 'linkedDeviceId', 'lastStatusCheck']);
  expect(local.set).toHaveBeenCalledWith({lastPhoneNotification:expect.objectContaining({status:'AUTH_REQUIRED',httpStatus:401})});
  expect(notifications.create).toHaveBeenCalledWith('phone-auth-required',expect.objectContaining({title:'Attendance Assistant'}));
});
it('validateToken detects and removes stale token on 401/403',async()=>{
  (fetch as jest.Mock).mockResolvedValue(response(401));
  const res = await PushClient.validateToken(true);
  expect(res.valid).toBe(false);
  expect(local.remove).toHaveBeenCalledWith(['extensionToken', 'linkedDeviceId', 'lastStatusCheck']);
  expect(local.set).toHaveBeenCalledWith({lastPhoneNotification:expect.objectContaining({status:'AUTH_REQUIRED',httpStatus:401})});
});
it('validateToken returns valid on 200 linked',async()=>{
  (fetch as jest.Mock).mockResolvedValue(response(200,{linked:true,deviceId:'dev-456',enabled:true}));
  const res = await PushClient.validateToken(true);
  expect(res.valid).toBe(true);
  expect(res.deviceId).toBe('dev-456');
  expect(local.remove).not.toHaveBeenCalled();
});


it('temporary status failure retains credential but never confirms CONNECTED',async()=>{
  (fetch as jest.Mock).mockRejectedValue(new TypeError('private-sentinel'));
  const result=await PushClient.validateToken(true);
  expect(result).toEqual(expect.objectContaining({valid:false,state:'ERROR'}));expect(local.remove).not.toHaveBeenCalled();
});
it('notify 403 revokes local stale credentials without retry',async()=>{
  (fetch as jest.Mock).mockResolvedValue({ok:false,status:403,json:async()=>({}),headers:{get:()=>null}});
  await send();expect(fetch).toHaveBeenCalledTimes(1);expect(local.remove).toHaveBeenCalledWith(['extensionToken','linkedDeviceId','lastStatusCheck']);
});
