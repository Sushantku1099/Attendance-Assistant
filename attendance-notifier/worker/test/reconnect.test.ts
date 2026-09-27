import {it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext,createContext} from 'node:vm';
import {PUBLIC} from './helpers';
const source=readFileSync('../pwa/app.js','utf8');
function browser(options:any={}) {
  const elements:any={},events:string[]=[];
  const local=new Map([['deviceId','existing-device']]);
  let existing:any=options.fresh?null:{options:{applicationServerKey:Buffer.from(PUBLIC,'base64url')},unsubscribe:async()=>{events.push('unsubscribe');if(options.unsubscribeFailure)return false;existing=null;return true;}};
  const fresh={endpoint:'https://fcm.googleapis.com/new'};
  const registration={pushManager:{getSubscription:async()=>existing,subscribe:async(args:any)=>{events.push('subscribe');expect(Array.from(args.applicationServerKey)).toEqual(Array.from(Buffer.from(PUBLIC,'base64url')));return fresh;}}};
  let interval:any;
  const context:any=createContext({
    document:{getElementById:(id:string)=>elements[id]||=( {style:{},addEventListener:vi.fn()} )},
    localStorage:{getItem:(key:string)=>local.get(key),setItem:(key:string,v:string)=>local.set(key,v)},
    crypto,Uint8Array,atob,AbortController,TypeError,setTimeout,clearTimeout,clearInterval:vi.fn(),setInterval:(fn:any)=>{interval=fn;return 1;},
    navigator:{serviceWorker:{register:async()=>registration,ready:Promise.resolve(registration)}},
    Notification:{permission:options.permission||'granted',requestPermission:async()=>options.permission||'granted'},
    window:{Notification:{},addEventListener:vi.fn()},console:{error:vi.fn()},
    fetch:vi.fn(async(url:string,init:any)=>{
      const route=url.split('/api/v1')[1];events.push(route);
      if(options.networkFailure)throw new TypeError('Failed to fetch');
      let data:any={success:true};
      if(route==='/config'){expect(init.cache).toBe('no-store');data={vapidPublicKey:PUBLIC};}
      if(route==='/register'){
        const body=JSON.parse(init.body);expect(body).toEqual({deviceId:'existing-device',subscription:fresh,vapidPublicKey:PUBLIC});
        expect(init.headers.Authorization).toMatch(/^Bearer [a-f0-9]{64}$/);
        data={success:!options.badReceipt,deviceId:'existing-device',vapidPublicKey:PUBLIC};
      }
      if(route.startsWith('/status/'))data={registered:true,linked:true,pairingPending:!!options.pairingPending};
      if(route==='/pair')data={pairingCode:'123456',expiresIn:300};
      return {ok:!(options.unlinkFailure&&route==='/unlink'),json:async()=>data};
    })
  });
  // Individual flows are invoked explicitly; startup check is tested independently.
  runInNewContext(source.replace(/checkStatus\(\);\s*$/,''),context);
  return {context,elements,events,local,run:(code:string)=>runInNewContext(code,context),tick:()=>interval?.()};
}
it('reconnect removes previous subscription before fetching key and registering fresh subscription',async()=>{
  const h=browser();await h.run('subscribe()');
  expect(h.events).toEqual(['/device/claim','unsubscribe','/config','subscribe','/register','/pair']);
  expect(h.elements['connection-status'].textContent).toBe('Connected');expect(h.local.get('deviceId')).toBe('existing-device');
});
it('fresh enable uses config and registers',async()=>{const h=browser({fresh:true});await h.run('subscribe()');expect(h.events).toEqual(['/device/claim','/config','subscribe','/register','/pair']);});
it('unsubscribe failure stops flow without reusing old subscription',async()=>{const h=browser({unsubscribeFailure:true});await h.run('subscribe()');expect(h.events).toEqual(['/device/claim','unsubscribe']);expect(h.elements['connection-status'].textContent).toBe('Not connected');});
it('denied permission performs no registration',async()=>{const h=browser({permission:'denied'});await h.run('subscribe()');expect(h.events).toEqual([]);expect(h.elements['error-message'].textContent).toContain('Allow notifications');});
it('registration receipt must confirm success',async()=>{const h=browser({badReceipt:true});await h.run('subscribe()');expect(h.events).not.toContain('/pair');expect(h.elements['connection-status'].textContent).toBe('Not connected');});
it('startup validates subscription and server without reconnecting',async()=>{const h=browser();await h.run('checkStatus()');expect(h.elements['connection-status'].textContent).toBe('Connected');expect(h.events).not.toContain('unsubscribe');expect(h.events).not.toContain('/register');});
it('network failure shows unverified state',async()=>{const h=browser({networkFailure:true});await h.run('checkStatus()');expect(h.elements['connection-status'].textContent).toBe('Connection unverified');expect(h.elements['error-message'].textContent).toContain('Connection unavailable');});
it('unlink needs acknowledged server revocation',async()=>{const h=browser();await h.run('unlink()');expect(h.events).toEqual(['/unlink']);expect(h.elements['extension-status'].textContent).toBe('Not linked');});
it('failed unlink does not claim disconnection',async()=>{const h=browser({unlinkFailure:true});await h.run('unlink()');expect(h.elements['extension-status']).toBeUndefined();expect(h.elements['error-message'].textContent).toBeTruthy();});
it('new pairing code does not stop polling just because previous extension was linked',async()=>{const h=browser({pairingPending:true});await h.run('generatePairingCode()');await h.tick();expect(h.elements['pairing-code'].textContent).toBe('123456');});
it('rapid reconnect clicks create only one subscription',async()=>{const h=browser();await Promise.all([h.run('subscribe()'),h.run('subscribe()')]);expect(h.events.filter(x=>x==='subscribe')).toHaveLength(1);});
it('PWA assets contain no hardcoded public key or private secret and require fresh assets',()=>{
  expect(source).not.toMatch(/VAPID_PRIVATE_KEY|APP_AUTH_TOKEN|extensionToken|BKht8FO/);
  expect(source).not.toMatch(/['"][A-Za-z0-9_-]{87}['"]/);
  expect(readFileSync('../pwa/index.html','utf8')).toContain('app.js?v=');
  expect(readFileSync('../pwa/index.html','utf8')).not.toContain('Send Test Notification');
  expect(readFileSync('../pwa/_headers','utf8')).toContain('no-store');
});
function serviceWorker(){
  const handlers:any={},showNotification=vi.fn().mockResolvedValue(undefined),focus=vi.fn().mockResolvedValue(undefined),openWindow=vi.fn();
  const clients={claim:vi.fn(),matchAll:vi.fn().mockResolvedValue([{url:'https://phone.example/index.html',focus}]),openWindow};
  runInNewContext(readFileSync('../pwa/sw.js','utf8'),{self:{addEventListener:(name:string,fn:any)=>handlers[name]=fn,skipWaiting:vi.fn(),registration:{scope:'https://phone.example/',showNotification}},clients,caches:{keys:async()=>['obsolete'],delete:vi.fn()},fetch:vi.fn().mockRejectedValue(Error('offline')),Response});
  const dispatch=async(type:string,data:any)=>{let promise;handlers[type]({...data,waitUntil:(p:any)=>promise=p});await promise;};
  return {handlers,showNotification,focus,openWindow,clients,dispatch};
}
it.each([undefined,{json:()=>{throw Error('malformed');}},{json:()=>null},{json:()=>({type:'unknown'})}])('service worker displays safe fallback for missing/malformed payload',async data=>{const h=serviceWorker();await h.dispatch('push',{data});expect(h.showNotification).toHaveBeenCalledWith('Attendance Assistant',expect.objectContaining({body:expect.stringContaining('has an update')}));});
it('service worker push uses event tag and safe message',async()=>{const h=serviceWorker();await h.dispatch('push',{data:{json:()=>({eventId:'event-1',message:'Delivered'})}});expect(h.showNotification).toHaveBeenCalledWith('Attendance Assistant',expect.objectContaining({body:'Delivered',tag:'event-1',renotify:false}));});
it('click focuses existing PWA and ignores untrusted payload URL',async()=>{const h=serviceWorker();await h.dispatch('notificationclick',{notification:{close:vi.fn(),data:{url:'https://evil.example'}}});expect(h.focus).toHaveBeenCalledTimes(1);expect(h.openWindow).not.toHaveBeenCalled();});
it('click opens only PWA scope when no window exists',async()=>{const h=serviceWorker();h.clients.matchAll.mockResolvedValue([]);await h.dispatch('notificationclick',{notification:{close:vi.fn()}});expect(h.openWindow).toHaveBeenCalledWith('https://phone.example/');});
it('activation claims clients',async()=>{const h=serviceWorker();await h.dispatch('activate',{});expect(h.clients.claim).toHaveBeenCalled();});
