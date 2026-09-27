import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {harness,DEVICE,OWNER,SUB,PUBLIC,EVENT} from './helpers';
import {sha256,VALID_TYPES} from '../src/index';
let h:ReturnType<typeof harness>;
beforeEach(()=>{h=harness();vi.stubGlobal('fetch',vi.fn().mockImplementation(async()=>new Response('',{status:201})));vi.spyOn(console,'log').mockImplementation(()=>{});vi.spyOn(console,'warn').mockImplementation(()=>{});});
afterEach(()=>{h.db.close();vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers();});
it('health is public and config returns only current public key',async()=>{
  expect((await h.request('health')).status).toBe(200);
  const res=await h.request('config');expect(await res.json()).toEqual({vapidPublicKey:PUBLIC});expect(res.headers.get('cache-control')).toBe('no-store');
});
it('config fails closed when missing',async()=>{h.env.VAPID_PUBLIC_KEY='';expect((await h.request('config')).status).toBe(503);});
it.each(['test','test-device'])('removed endpoint %s cannot send push',async route=>{expect((await h.request(route,{})).status).toBe(404);expect(fetch).not.toHaveBeenCalled();});
it('CORS permits exact origins only',async()=>{
  expect((await h.request('config',undefined,undefined,{Origin:'https://evil.example'})).status).toBe(403);
  const res=await h.request('config');expect(res.headers.get('access-control-allow-origin')).toBe('https://phone.example');
  expect((await h.request('notify',EVENT,undefined,{Origin:'null'})).status).toBe(403);
});
it('rejects malformed and oversized JSON',async()=>{
  expect((await h.request('register','{')).status).toBe(400);
  expect((await h.request('register',{padding:'x'.repeat(9000)})).status).toBe(413);
});
it('registration requires device ownership',async()=>{expect((await h.request('register',{deviceId:DEVICE,subscription:SUB,vapidPublicKey:PUBLIC})).status).toBe(403);});
it('valid registration stores clean subscription and receipt',async()=>{await h.register();expect(h.read(`sub:${DEVICE}`).subscription).toEqual(SUB);expect(JSON.parse(h.legacy.get(`sub:${DEVICE}`)!).enabled).toBe(true);});
it('registration overwrites stale subscription and preserves createdAt',async()=>{
  await h.register();const createdAt=h.read(`sub:${DEVICE}`).createdAt;
  const token=await h.link();
  const res=await h.request('register',{deviceId:DEVICE,subscription:{...SUB,endpoint:SUB.endpoint+'-new'},vapidPublicKey:PUBLIC},OWNER);
  expect(res.status).toBe(200);expect(h.read(`sub:${DEVICE}`).createdAt).toBe(createdAt);expect(h.read(`sub:${DEVICE}`).subscription.endpoint.endsWith('-new')).toBe(true);
  expect((await h.request('notify',EVENT,token)).status).toBe(401);
  const newToken=await h.link();expect((await h.request('notify',EVENT,newToken)).status).toBe(200);
});
it.each(['http://fcm.googleapis.com/test','https://evil.example/test','https://127.0.0.1/test','https://fcm.googleapis.com:8443/test','https://user@fcm.googleapis.com/test'])('rejects untrusted push endpoint %s',async endpoint=>{await h.register();expect((await h.request('register',{deviceId:DEVICE,subscription:{...SUB,endpoint},vapidPublicKey:PUBLIC},OWNER)).status).toBe(400);});
it('rejects invalid curve key, expired subscription and stale VAPID key',async()=>{
  await h.register();
  for(const subscription of [{...SUB,keys:{p256dh:'invalid',auth:'invalid'}},{...SUB,expirationTime:1}])expect((await h.request('register',{deviceId:DEVICE,subscription,vapidPublicKey:PUBLIC},OWNER)).status).toBe(400);
  expect((await h.request('register',{deviceId:DEVICE,subscription:SUB,vapidPublicKey:'stale'},OWNER)).status).toBe(409);
});
it('legacy device claim requires proof and does not break active extension',async()=>{
  h.legacy.set(`sub:${DEVICE}`,JSON.stringify({deviceId:DEVICE,subscription:SUB,enabled:true}));
  expect((await h.request('device/claim',{deviceId:DEVICE,deviceToken:OWNER})).status).toBe(403);
  expect((await h.request('device/claim',{deviceId:DEVICE,deviceToken:OWNER,subscription:SUB})).status).toBe(200);
  expect((await h.request('device/claim',{deviceId:DEVICE,deviceToken:'b'.repeat(64),subscription:SUB})).status).toBe(403);
});
it('pair requires registered owned device',async()=>{expect((await h.request('pair',{deviceId:DEVICE})).status).toBe(403);await h.request('device/claim',{deviceId:DEVICE,deviceToken:OWNER});expect((await h.request('pair',{deviceId:DEVICE},OWNER)).status).toBe(404);});
it('pair code is six digits, five minutes, single-use and generates random token',async()=>{
  await h.register();const code=await h.pair();expect(code).toMatch(/^\d{6}$/);
  const pair=h.read('pair:'+await sha256(code));expect(pair.expiresAt-Date.now()).toBeLessThanOrEqual(300000);
  const res=await h.request('link',{pairingCode:code});const data=await res.json();expect(res.status).toBe(200);expect(data.extensionToken).toMatch(/^[a-f0-9]{64}$/);expect(data.deviceId).toBe(DEVICE);
  expect((await h.request('link',{pairingCode:code})).status).toBe(403);
  const stored=JSON.stringify(h.db.prepare('SELECT * FROM records').all());expect(stored).not.toContain(data.extensionToken);expect(stored).not.toContain(OWNER);
});
it('replacement invalidates old code',async()=>{await h.register();const old=await h.pair(),fresh=await h.pair();expect((await h.request('link',{pairingCode:old})).status).toBe(403);expect((await h.request('link',{pairingCode:fresh})).status).toBe(200);});
it('expired code and invalid code have generic errors',async()=>{
  await h.register();const code=await h.pair();vi.spyOn(Date,'now').mockReturnValue(Date.now()+301000);
  for(const pairingCode of [code,'123','bad','999999']){const res=await h.request('link',{pairingCode});expect(res.status).toBe(403);expect((await res.json()).message).toBe('Invalid or expired pairing code');}
});
it('concurrent code reuse has one winner',async()=>{await h.register();const code=await h.pair();const responses=await Promise.all([h.request('link',{pairingCode:code}),h.request('link',{pairingCode:code})]);expect(responses.map(r=>r.status).sort()).toEqual([200,403]);});
it('link brute force is rate limited',async()=>{for(let i=0;i<10;i++)expect((await h.request('link',{pairingCode:'000000'})).status).toBe(403);const res=await h.request('link',{pairingCode:'000000'});expect(res.status).toBe(429);expect(res.headers.get('retry-after')).toBe('60');});
it.each(['pair','register','unlink'])('%s is rate limited',async route=>{let response;for(let i=0;i<12;i++)response=await h.request(route,{deviceId:DEVICE},OWNER);expect(response!.status).toBe(429);});
it('relink replaces token and old token is revoked',async()=>{await h.register();const old=await h.link(),fresh=await h.link();expect(fresh).not.toBe(old);expect((await h.request('notify',EVENT,old)).status).toBe(401);expect((await h.request('notify',EVENT,fresh)).status).toBe(200);});
it('unlink revokes token before reporting success',async()=>{await h.register();const token=await h.link();expect((await h.request('unlink',{},token)).status).toBe(200);expect((await h.request('notify',EVENT,token)).status).toBe(401);expect((await h.request('unlink',{},token)).status).toBe(401);});
it('phone owner can unlink and status requires ownership',async()=>{await h.register();const token=await h.link();expect((await h.request(`status/${DEVICE}`)).status).toBe(403);expect((await h.request('unlink',{deviceId:DEVICE},OWNER)).status).toBe(200);expect((await h.request('notify',EVENT,token)).status).toBe(401);});
it('authenticated status endpoint validates valid, revoked and unlinked tokens',async()=>{
  await h.register();
  expect((await h.request('status')).status).toBe(401);
  const token=await h.link();
  const res=await h.request('status',undefined,token);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({linked:true,deviceId:DEVICE,enabled:true});
  expect((await h.request('status',undefined,'b'.repeat(64))).status).toBe(401);
  await h.request('unlink',{},token);
  expect((await h.request('status',undefined,token)).status).toBe(401);
});
it('legacy token migrates without exposing or retaining plaintext',async()=>{
  const token='c'.repeat(64);h.legacy.set(`token:${token}`,DEVICE);h.legacy.set(`devtoken:${DEVICE}`,token);h.legacy.set(`sub:${DEVICE}`,JSON.stringify({subscription:SUB,enabled:true}));
  expect((await h.request('notify',EVENT,token)).status).toBe(200);
  expect(h.legacy.has(`token:${token}`)).toBe(false);expect(h.legacy.has(`devtoken:${DEVICE}`)).toBe(false);
  expect(h.read(`auth:${await sha256(token)}`).tokenHash).toBe(await sha256(token));
  expect((await h.request('unlink',{},token)).status).toBe(200);expect((await h.request('notify',EVENT,token)).status).toBe(401);
});
it('migration stops at its deadline',async()=>{h.env.LEGACY_TOKEN_MIGRATION_UNTIL='2000-01-01';const token='c'.repeat(64);h.legacy.set(`token:${token}`,DEVICE);h.legacy.set(`devtoken:${DEVICE}`,token);expect((await h.request('notify',EVENT,token)).status).toBe(401);});
it.each([undefined,'d'.repeat(64)])('missing/invalid auth is rejected',async token=>{expect((await h.request('notify',EVENT,token)).status).toBe(401);});
it('disabled and expired tokens cannot notify',async()=>{
  await h.register();const token=await h.link(),key=`auth:${await sha256(token)}`,meta=h.read(key);
  h.write(key,{...meta,enabled:false});expect((await h.request('notify',EVENT,token)).status).toBe(401);
  h.write(key,{...meta,expiresAt:1});expect((await h.request('notify',EVENT,token)).status).toBe(401);
});
it.each([{type:'UNKNOWN_EVENT'},{eventId:''},{date:'2026-02-30'},{message:''},{message:'x'.repeat(801)}])('invalid event is rejected',async patch=>{await h.register();const token=await h.link();expect((await h.request('notify',{...EVENT,...patch},token)).status).toBe(400);expect(fetch).not.toHaveBeenCalled();});
it.each([...VALID_TYPES])('accepts event type %s',async type=>{await h.register();const token=await h.link();expect((await h.request('notify',{...EVENT,type},token)).status).toBe(200);});
it('concurrent duplicates and coordinator restart never resend',async()=>{
  await h.register();const token=await h.link();const responses=await Promise.all([h.request('notify',EVENT,token),h.request('notify',EVENT,token)]);expect(responses.every(r=>r.status===200)).toBe(true);expect(fetch).toHaveBeenCalledTimes(1);
  h.restart();const res=await h.request('notify',EVENT,token);expect((await res.json()).already_processed).toBe(true);expect(fetch).toHaveBeenCalledTimes(1);
});
it('notification budget prevents unique-event spam',async()=>{await h.register();const token=await h.link();for(let i=0;i<10;i++)expect((await h.request('notify',{...EVENT,eventId:`event-${i}`},token)).status).toBe(200);expect((await h.request('notify',{...EVENT,eventId:'event-extra'},token)).status).toBe(429);});
it.each([404,410])('push %i disables subscription and revokes token',async status=>{await h.register();const token=await h.link();(fetch as any).mockResolvedValue(new Response('',{status}));expect((await h.request('notify',EVENT,token)).status).toBe(410);expect(h.read(`sub:${DEVICE}`).enabled).toBe(false);expect((await h.request('notify',EVENT,token)).status).toBe(401);});
it.each([500,502,503,504])('explicit push %i permits bounded client retry',async status=>{await h.register();const token=await h.link();(fetch as any).mockResolvedValueOnce(new Response('',{status}));expect((await h.request('notify',EVENT,token)).status).toBe(503);expect((await h.request('notify',EVENT,token)).status).toBe(200);});
it('push 403 does not expose provider response',async()=>{await h.register();const token=await h.link();(fetch as any).mockResolvedValue(new Response('sensitive-provider-detail',{status:403}));const res=await h.request('notify',EVENT,token);expect(res.status).toBe(502);expect(await res.text()).not.toContain('sensitive-provider-detail');});
it('network timeout marks uncertain and suppresses replay after restart',async()=>{await h.register();const token=await h.link();(fetch as any).mockRejectedValue(new DOMException('secret-error','AbortError'));const res=await h.request('notify',EVENT,token);expect(res.status).toBe(504);h.restart();expect((await h.request('notify',EVENT,token)).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(1);});
it('alarm expires dedup and rate records',async()=>{await h.register();const token=await h.link();await h.request('notify',EVENT,token);vi.spyOn(Date,'now').mockReturnValue(Date.now()+8*86400000);await h.alarm();expect(h.read(`notify:${DEVICE}:${EVENT.eventId}`)).toBeNull();expect(h.read(`auth:${await sha256(token)}`)).not.toBeNull();});

it('stale KV replicas cannot resurrect a migrated and revoked legacy token',async()=>{
  const token='c'.repeat(64);
  h.legacy.set(`token:${token}`,DEVICE);h.legacy.set(`devtoken:${DEVICE}`,token);
  h.legacy.set(`sub:${DEVICE}`,JSON.stringify({subscription:SUB,enabled:true}));
  expect((await h.request('notify',EVENT,token)).status).toBe(200);
  expect((await h.request('unlink',{},token)).status).toBe(200);
  h.legacy.set(`token:${token}`,DEVICE);h.legacy.set(`devtoken:${DEVICE}`,token);
  h.restart();
  expect((await h.request('notify',EVENT,token)).status).toBe(401);
});
