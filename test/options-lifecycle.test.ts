/// <reference types="node" />
import fs from 'node:fs';
import ts from 'typescript';
const source = ts.transpileModule(fs.readFileSync('src/options/options.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
let data:Record<string,any>, api:any;
async function settle(){for(let i=0;i<20;i++)await Promise.resolve();}
async function click(id:string){document.getElementById(id)!.click();await settle();}
beforeEach(async()=>{
  document.body.innerHTML=fs.readFileSync('src/options/options.html','utf8');
  data={extensionToken:'a'.repeat(64),linkedDeviceId:'test-device-only'};
  api={storage:{local:{get:jest.fn(async()=>({...data})),set:jest.fn(async(p:any)=>Object.assign(data,p)),remove:jest.fn(async(keys:string[])=>keys.forEach(k=>delete data[k]))}},runtime:{sendMessage:jest.fn().mockResolvedValue({success:true})}};
  (globalThis as any).chrome=api;
  (globalThis as any).fetch=jest.fn(async(url:string)=>{
    if (url.includes('/status')) return {ok:true,status:200,json:async()=>({linked:true,deviceId:'test-device-only',enabled:true})};
    return {ok:true,status:200,json:async()=>({})};
  });
  jest.spyOn(AbortSignal,'timeout').mockReturnValue(new AbortController().signal);
  let ready:any;
  const spy=jest.spyOn(document,'addEventListener').mockImplementation((type:any,fn:any)=>{if(type==='DOMContentLoaded')ready=fn;});
  new Function(source)();spy.mockRestore();await ready();
});
afterEach(()=>jest.restoreAllMocks());
it('unlink removes credentials only after server revocation succeeds',async()=>{
  (fetch as jest.Mock).mockResolvedValue({ok:true,status:200});
  await click('unlinkBtn');
  expect(api.storage.local.set).toHaveBeenCalledWith({phoneUnlinkPending:true});
  expect(data.extensionToken).toBeUndefined();expect(data.linkedDeviceId).toBeUndefined();
});
it('failed unlink pauses sends and retains credential solely for revocation retry',async()=>{
  (fetch as jest.Mock).mockRejectedValue(Error('offline'));await click('unlinkBtn');
  expect(data.phoneUnlinkPending).toBe(true);expect(data.extensionToken).toBeDefined();
  expect(document.getElementById('error-message')!.textContent).toContain('Notifications are paused');
  (fetch as jest.Mock).mockResolvedValue({ok:true,status:200});await click('unlinkBtn');
  expect(data.extensionToken).toBeUndefined();
});
it('already-revoked credential is removed after server 401',async()=>{
  (fetch as jest.Mock).mockResolvedValue({ok:false,status:401});await click('unlinkBtn');expect(data.extensionToken).toBeUndefined();
});
it('link stores issued token only in extension local storage',async()=>{
  const issued='b'.repeat(64);
  (fetch as jest.Mock).mockImplementation(async(url:string)=>{
    if (url.includes('/link')) return {ok:true,status:200,json:async()=>({extensionToken:issued,deviceId:'test-device-only'})};
    if (url.includes('/status')) return {ok:true,status:200,json:async()=>({linked:true,deviceId:'test-device-only',enabled:true})};
    return {ok:true,status:200,json:async()=>({})};
  });
  (document.getElementById('pairingCodeInput') as HTMLInputElement).value='012345';await click('linkBtn');
  expect(data.extensionToken).toBe(issued);expect(data.phoneUnlinkPending).toBe(false);
  expect(localStorage.length).toBe(0);expect(document.body.textContent).not.toContain(issued);
});
it('invalid pairing input never reaches the network',async()=>{
  (fetch as jest.Mock).mockClear();
  (document.getElementById('pairingCodeInput') as HTMLInputElement).value='123';await click('linkBtn');expect(fetch).not.toHaveBeenCalled();
});
it('diagnostic uses background NotificationService message, not a direct notify fetch',async()=>{
  (fetch as jest.Mock).mockClear();
  data.lastPhoneNotification={status:'ACCEPTED',httpStatus:200};await click('diagnosticBtn');
  expect(api.runtime.sendMessage).toHaveBeenCalledWith({type:'DIAGNOSTIC_NOTIFICATION'});expect(fetch).not.toHaveBeenCalled();
  expect(document.getElementById('diagnosticStatus')!.textContent).toContain('HTTP 200');
});
it('stale token on page load is detected and automatically removed',async()=>{
  data={extensionToken:'revoked'.repeat(9).slice(0,64),linkedDeviceId:'stale-dev'};
  (fetch as jest.Mock).mockResolvedValue({ok:false,status:401,json:async()=>({error:'unauthorized'})});
  let ready:any;
  const spy=jest.spyOn(document,'addEventListener').mockImplementation((type:any,fn:any)=>{if(type==='DOMContentLoaded')ready=fn;});
  new Function(source)();spy.mockRestore();await ready();
  expect(data.extensionToken).toBeUndefined();
  expect(document.getElementById('unlinked-view')!.style.display).toBe('block');
  expect(document.getElementById('linked-view')!.style.display).toBe('none');
});
it('token validation failure during link rolls back token and reports failure',async()=>{
  const issued='c'.repeat(64);
  (fetch as jest.Mock).mockImplementation(async(url:string)=>{
    if (url.includes('/link')) return {ok:true,status:200,json:async()=>({extensionToken:issued,deviceId:'test-device-only'})};
    if (url.includes('/status')) return {ok:false,status:401,json:async()=>({error:'unauthorized'})};
    return {ok:true,status:200,json:async()=>({})};
  });
  (document.getElementById('pairingCodeInput') as HTMLInputElement).value='012345';await click('linkBtn');
  expect(data.extensionToken).toBeUndefined();
  expect(document.getElementById('error-message')!.textContent).toContain('Link Failed');
});

it('transient status failure retains credentials and displays an error, not connected',async()=>{
  (fetch as jest.Mock).mockRejectedValue(Error('offline'));
  let ready:any;const spy=jest.spyOn(document,'addEventListener').mockImplementation((type:any,fn:any)=>{if(type==='DOMContentLoaded')ready=fn;});
  new Function(source)();spy.mockRestore();await ready();
  expect(data.extensionToken).toBeDefined();expect(document.getElementById('linked-view')!.style.display).toBe('none');
  expect(document.getElementById('error-message')!.textContent).toContain('Unable to reach server');
});
