import {Dashboard} from '../src/background/dashboard';
import {PageObserver} from '../src/content/page-observer';
let api:any;
const url='https://attendance.example.com/dashboard';
const ready={readiness:'DASHBOARD_READY',todayDate:'2026-09-26',calendarStatus:'WORKING_DAY',actionState:'PUNCH_IN_AVAILABLE'};
beforeEach(()=>{
  jest.useFakeTimers();
  api={storage:{local:{set:jest.fn().mockResolvedValue(undefined)}},tabs:{query:jest.fn().mockResolvedValue([{id:1,url}]),get:jest.fn().mockResolvedValue({id:1,url}),create:jest.fn().mockResolvedValue({id:1,url}),update:jest.fn().mockResolvedValue({id:1,url}),sendMessage:jest.fn().mockResolvedValue(ready)}};
  (globalThis as any).chrome=api;
  jest.spyOn(console,'log').mockImplementation(()=>{});
});
afterEach(()=>{expect(api.tabs.sendMessage.mock.calls.every(([,message]:any)=>message.type==='GET_STATE')).toBe(true);jest.useRealTimers();jest.restoreAllMocks();});
async function prepare(){const p=Dashboard.prepare();await jest.runAllTimersAsync();return p;}
it('reuses existing dashboard and explicitly reads readiness',async()=>{expect((await prepare()).status).toBe('DASHBOARD_READY');expect(api.tabs.create).not.toHaveBeenCalled();expect(api.tabs.update).not.toHaveBeenCalled();expect(api.tabs.sendMessage).toHaveBeenCalledTimes(1);});
it('creates one inactive dashboard and waits for loading to complete',async()=>{api.tabs.query.mockResolvedValue([]);api.tabs.sendMessage.mockResolvedValueOnce({readiness:'PAGE_LOADING'});expect((await prepare()).status).toBe('DASHBOARD_READY');expect(api.tabs.create).toHaveBeenCalledWith({url,active:false});expect(api.tabs.sendMessage).toHaveBeenCalledTimes(2);});
it('concurrent preparation shares one creation',async()=>{api.tabs.query.mockResolvedValue([]);const a=Dashboard.prepare(),b=Dashboard.prepare();await jest.runAllTimersAsync();expect((await a).status).toBe('DASHBOARD_READY');await b;expect(api.tabs.create).toHaveBeenCalledTimes(1);});
it('reuses and navigates another attendance page',async()=>{api.tabs.query.mockResolvedValue([{id:1,url:url+'/attendance'}]);await prepare();expect(api.tabs.update).toHaveBeenCalledWith(1,{url});expect(api.tabs.create).not.toHaveBeenCalled();});
it('login URL stops preparation without navigation or credential reads',async()=>{api.tabs.query.mockResolvedValue([{id:1,url:'https://attendance.example.com/login'}]);expect((await prepare()).status).toBe('LOGIN_REQUIRED');expect(api.tabs.update).not.toHaveBeenCalled();expect(api.tabs.sendMessage).not.toHaveBeenCalled();});
it('redirect after opening is LOGIN_REQUIRED',async()=>{api.tabs.query.mockResolvedValue([]);api.tabs.get.mockResolvedValue({id:1,url:'https://attendance.example.com/login'});expect((await prepare()).status).toBe('LOGIN_REQUIRED');});
it('login DOM response is LOGIN_REQUIRED, not unknown state',async()=>{api.tabs.sendMessage.mockResolvedValue({readiness:'LOGIN_REQUIRED'});expect((await prepare()).status).toBe('LOGIN_REQUIRED');});
it('unresponsive content script has bounded timeout and next call recovers',async()=>{api.tabs.sendMessage.mockImplementation(()=>new Promise(()=>{}));expect((await prepare()).reason).toBe('content_script_unavailable');expect(api.tabs.sendMessage.mock.calls.length).toBeLessThanOrEqual(5);api.tabs.sendMessage.mockResolvedValue(ready);expect((await prepare()).status).toBe('DASHBOARD_READY');});
it('loading page cannot be called ready simply because it exists',async()=>{api.tabs.sendMessage.mockResolvedValue({readiness:'PAGE_LOADING'});expect((await prepare()).status).toBe('DASHBOARD_UNAVAILABLE');expect(api.tabs.create).not.toHaveBeenCalled();});
it('manual login is recovered on next preparation',async()=>{api.tabs.get.mockResolvedValueOnce({id:1,url:'https://attendance.example.com/login'});expect((await prepare()).status).toBe('LOGIN_REQUIRED');expect((await prepare()).status).toBe('DASHBOARD_READY');});
it('DOM login detection reads presence only and never reads password value',()=>{document.body.innerHTML='<input type="password" value="test-only">';const input=document.querySelector('input')!;const read=jest.spyOn(input,'value','get');expect(new PageObserver().getCurrentState().readiness).toBe('LOGIN_REQUIRED');expect(read).not.toHaveBeenCalled();});
it('stale content-script connection reloads at most once and recovers',async()=>{
  api.tabs.get.mockResolvedValue({id:1,url,status:'complete'});api.tabs.reload=jest.fn().mockResolvedValue(undefined);
  api.tabs.sendMessage.mockRejectedValueOnce(Error('receiving end unavailable'));
  expect((await prepare()).status).toBe('DASHBOARD_READY');expect(api.tabs.reload).toHaveBeenCalledTimes(1);
});
