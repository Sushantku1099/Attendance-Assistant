import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import { sendWebPush } from './web-push';
import type { Bindings, PushSubscription, Store } from './types';
export type { Bindings } from './types';

const TOKEN_TTL = 90 * 86400;
const EVENT_TTL = 7 * 86400;
export const sha256 = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
const validToken = (t: unknown): t is string => typeof t === 'string' && /^[a-f0-9]{64}$/.test(t);
const validDevice = (t: unknown): t is string => typeof t === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(t);
const bearer = (c: any) => c.req.header('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
const error = (c: any, status: number, code: string, message: string) => c.json({ error: code, message }, status);
const now = () => new Date().toISOString();
export const VALID_TYPES = new Set(['PUNCH_IN_SUCCESS','PUNCH_OUT_SUCCESS','SKIPPED_HOLIDAY','SKIPPED_LEAVE','SKIPPED_ALREADY_DONE','ACTION_FAILED','UNKNOWN_DATE','UNKNOWN_STATE','WEBSITE_UNAVAILABLE','DASHBOARD_UNAVAILABLE','TEST_NOTIFICATION','LOGIN_REQUIRED','AUTH_REQUIRED','PUSH_EXPIRED']);

export async function validSubscription(s: any): Promise<boolean> {
  try {
    const url = new URL(s.endpoint);
    const allowed = url.hostname === 'fcm.googleapis.com' || url.hostname === 'updates.push.services.mozilla.com' || url.hostname.endsWith('.push.services.mozilla.com') || url.hostname === 'web.push.apple.com';
    if (!allowed || url.protocol !== 'https:' || url.username || url.password || url.port || s.endpoint.length > 2048) return false;
    const decode = (v: string) => Uint8Array.from(atob(v.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
    if (typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string' || !/^[\w-]{87}$/.test(s.keys.p256dh) || !/^[\w-]{22}$/.test(s.keys.auth)) return false;
    const key = decode(s.keys.p256dh);
    if (key.length !== 65 || key[0] !== 4 || decode(s.keys.auth).length !== 16) return false;
    await crypto.subtle.importKey('raw', key, {name:'ECDH',namedCurve:'P-256'},false,[]);
    return s.expirationTime == null || (Number.isFinite(s.expirationTime) && s.expirationTime > Date.now());
  } catch { return false; }
}
async function subscription(env: Bindings, device: string) {
  let sub = await env.STORE.get(`sub:${device}`);
  if (!sub) {
    const legacy = await env.SUBSCRIPTIONS_KV.get(`sub:${device}`);
    if (legacy) { sub = JSON.parse(legacy); await env.STORE.put(`sub:${device}`, sub); }
  }
  return sub;
}
async function revoke(env: Bindings, device: string) {
  // A strongly consistent tombstone prevents stale KV reads resurrecting revoked tokens.
  await env.STORE.put(`legacy-disabled:${device}`,true);
  const active = await env.STORE.get<string>(`active:${device}`);
  if (active) await env.STORE.delete(`auth:${active}`);
  await env.STORE.delete(`active:${device}`);
  const legacy = await env.SUBSCRIPTIONS_KV.get(`devtoken:${device}`);
  if (legacy) await env.SUBSCRIPTIONS_KV.delete(`token:${legacy}`);
  await env.SUBSCRIPTIONS_KV.delete(`devtoken:${device}`);
  await env.SUBSCRIPTIONS_KV.delete(`linked:${device}`);
  const code = await env.STORE.get<string>(`pairdev:${device}`);
  if (code) await env.STORE.delete(`pair:${code}`);
  await env.STORE.delete(`pairdev:${device}`);
}
async function authenticate(c: any) {
  const token = bearer(c);
  if (!token) return null;
  const env: Bindings = c.env;
  const hash = await sha256(token);
  let meta = await env.STORE.get(`auth:${hash}`);
  // One-way migration: retain currently linked extensions, remove plaintext indexes.
  if (!meta && Date.now() < Date.parse(env.LEGACY_TOKEN_MIGRATION_UNTIL)) {
    const device = await env.SUBSCRIPTIONS_KV.get(`token:${token}`);
    if (device && !(await env.STORE.get(`legacy-disabled:${device}`)) && await env.SUBSCRIPTIONS_KV.get(`devtoken:${device}`) === token && !(await env.STORE.get(`active:${device}`))) {
      meta = { tokenHash: hash, deviceId: device, createdAt: now(), updatedAt: now(), lastUsedAt: now(), expiresAt: Date.now()+TOKEN_TTL*1000, enabled:true };
      await env.STORE.put(`auth:${hash}`,meta,TOKEN_TTL);
      await env.STORE.put(`active:${device}`,hash,TOKEN_TTL);
      await env.STORE.put(`legacy-disabled:${device}`,true);
      await env.SUBSCRIPTIONS_KV.delete(`token:${token}`);
      await env.SUBSCRIPTIONS_KV.delete(`devtoken:${device}`);
    }
  }
  if (!meta?.enabled || meta.expiresAt <= Date.now() || await env.STORE.get(`active:${meta.deviceId}`) !== hash) return null;
  meta.lastUsedAt = now();
  await env.STORE.put(`auth:${hash}`,meta,Math.max(1, Math.ceil((meta.expiresAt-Date.now())/1000)));
  return meta;
}
async function owner(c: any, device: string) {
  const token = bearer(c);
  return !!token && await c.env.STORE.get(`owner:${device}`) === await sha256(token);
}

export const api = new Hono<{Bindings: Bindings}>();
api.onError((_err,c) => { console.error(JSON.stringify({event:'worker_error',category:'internal_error'})); return error(c,503,'temporarily_unavailable','Please try again later.'); });
api.notFound(c => error(c,404,'not_found','Endpoint not found.'));
api.use('*', async (c,next) => {
  c.header('Cache-Control','no-store');
  const origin = c.req.header('Origin');
  const allowed = (c.env.ALLOWED_ORIGINS || '').split(',');
  if (origin && !allowed.includes(origin)) return error(c,403,'origin_not_allowed','Origin not allowed.');
  return cors({origin: origin || '',allowMethods:['GET','POST','OPTIONS'],allowHeaders:['Content-Type','Authorization'],maxAge:600})(c,next);
});
api.use('*', bodyLimit({ maxSize: 8192, onError: c => error(c,413,'payload_too_large','Request is too large.') }));
api.use('*', async (c,next) => {
  if (c.req.method !== 'POST') return next();
  // IP comes from Cloudflare, not a client supplied forwarding header.
  const scope = c.req.path.split('/').pop()!;
  const limits: Record<string, number> = {link:10,pair:6,register:6,claim:6,unlink:10,notify:60};
  if (!(scope in limits)) return next();
  const key = `rate:${scope}:${await sha256(c.req.header('CF-Connecting-IP') || 'unknown')}:${Math.floor(Date.now()/60000)}`;
  const count = await c.env.STORE.get<number>(key) || 0;
  if (count >= limits[scope]) { c.header('Retry-After','60'); return error(c,429,'rate_limited','Please wait before trying again.'); }
  await c.env.STORE.put(key,count+1,120);
  if (scope !== 'unlink' || c.req.header('Content-Type')?.includes('application/json')) {
    try { const body = await c.req.json(); if (!body || Array.isArray(body) || typeof body !== 'object') throw 0; }
    catch { return error(c,400,'invalid_json','A JSON object is required.'); }
  }
  return next();
});
api.get('/api/v1/health', c => c.json({status:'ok',timestamp:now()}));
api.get('/api/v1/config', c => c.env.VAPID_PUBLIC_KEY ? c.json({vapidPublicKey:c.env.VAPID_PUBLIC_KEY}) : error(c,503,'config_unavailable','Push configuration unavailable.'));

// Prove ownership using the existing browser subscription during upgrade.
api.post('/api/v1/device/claim', async c => {
  const body = await c.req.json(); const {deviceId,deviceToken} = body;
  if (!validDevice(deviceId) || !validToken(deviceToken)) return error(c,400,'invalid_device','Invalid device credentials.');
  const hash = await sha256(deviceToken); const existingOwner = await c.env.STORE.get(`owner:${deviceId}`);
  if (existingOwner) return existingOwner === hash ? c.json({success:true}) : error(c,403,'device_unauthorized','Device ownership could not be verified.');
  const stored = await subscription(c.env,deviceId);
  if (stored && JSON.stringify(stored.subscription) !== JSON.stringify(body.subscription)) {
    const a=stored.subscription,b=body.subscription;
    if (!b || a.endpoint !== b.endpoint || a.keys.p256dh !== b.keys?.p256dh || a.keys.auth !== b.keys?.auth) return error(c,403,'device_unauthorized','Device ownership could not be verified.');
  }
  await c.env.STORE.put(`owner:${deviceId}`,hash);
  return c.json({success:true});
});
api.post('/api/v1/register', async c => {
  const {deviceId,subscription:sub,vapidPublicKey} = await c.req.json();
  if (!validDevice(deviceId) || !(await validSubscription(sub))) return error(c,400,'invalid_subscription','A valid push subscription is required.');
  if (!(await owner(c,deviceId))) return error(c,403,'device_unauthorized','Device ownership is required.');
  if (vapidPublicKey !== c.env.VAPID_PUBLIC_KEY) return error(c,409,'config_changed','Push configuration changed. Reconnect again.');
  const previous = await subscription(c.env,deviceId);
  const clean: PushSubscription = {endpoint:sub.endpoint,expirationTime:sub.expirationTime??null,keys:{p256dh:sub.keys.p256dh,auth:sub.keys.auth}};
  const stored = {deviceId,subscription:clean,createdAt:previous?.createdAt||now(),updatedAt:now(),enabled:true};
  await c.env.STORE.put(`sub:${deviceId}`,stored);
  await c.env.SUBSCRIPTIONS_KV.put(`sub:${deviceId}`,JSON.stringify(stored));
  await revoke(c.env,deviceId);
  return c.json({success:true,deviceId,vapidPublicKey:c.env.VAPID_PUBLIC_KEY});
});
api.post('/api/v1/pair', async c => {
  const {deviceId}=await c.req.json();
  if (!validDevice(deviceId)) return error(c,400,'invalid_device','Invalid device.');
  if (!(await owner(c,deviceId))) return error(c,403,'device_unauthorized','Device ownership is required.');
  const sub=await subscription(c.env,deviceId);
  if (!sub?.enabled) return error(c,404,'subscription_unavailable','Reconnect this device first.');
  const old=await c.env.STORE.get<string>(`pairdev:${deviceId}`);
  if(old) await c.env.STORE.delete(`pair:${old}`);
  let code='', hash='';
  for(let i=0;i<10;i++) {
    let n; do { n=crypto.getRandomValues(new Uint32Array(1))[0]; } while(n>=4294000000);
    code=String(n%1000000).padStart(6,'0'); hash=await sha256(code);
    if(hash!==old && !(await c.env.STORE.get(`pair:${hash}`))) break;
    code='';
  }
  if(!code) return error(c,503,'temporarily_unavailable','Please try again.');
  const expiresAt=Date.now()+300000;
  await c.env.STORE.put(`pair:${hash}`,{deviceId,expiresAt},300);
  await c.env.STORE.put(`pairdev:${deviceId}`,hash,300);
  return c.json({success:true,pairingCode:code,expiresIn:300,expiresAt:new Date(expiresAt).toISOString()});
});
api.post('/api/v1/link',async c=>{
  const {pairingCode}=await c.req.json();
  const invalid=()=>error(c,403,'invalid_pairing_code','Invalid or expired pairing code');
  if(typeof pairingCode!=='string'||!/^\d{6}$/.test(pairingCode)) return invalid();
  const hash=await sha256(pairingCode), pair=await c.env.STORE.get(`pair:${hash}`);
  if(!pair||pair.expiresAt<=Date.now()||await c.env.STORE.get(`pairdev:${pair.deviceId}`)!==hash) return invalid();
  await revoke(c.env,pair.deviceId);
  const token=randomToken(),tokenHash=await sha256(token),expiresAt=Date.now()+TOKEN_TTL*1000;
  await c.env.STORE.put(`auth:${tokenHash}`,{tokenHash,deviceId:pair.deviceId,createdAt:now(),updatedAt:now(),lastUsedAt:now(),expiresAt,enabled:true},TOKEN_TTL);
  await c.env.STORE.put(`active:${pair.deviceId}`,tokenHash,TOKEN_TTL);
  return c.json({extensionToken:token,deviceId:pair.deviceId,expiresAt});
});
api.post('/api/v1/unlink',async c=>{
  const meta=await authenticate(c);
  let device=meta?.deviceId;
  if(!device && c.req.header('Content-Type')?.includes('application/json')) {
    const {deviceId}=await c.req.json();
    if(validDevice(deviceId)&&await owner(c,deviceId)) device=deviceId;
  }
  if(!device) return error(c,401,'unauthorized','Invalid or revoked credentials.');
  await revoke(c.env,device);
  return c.json({success:true});
});
api.get('/api/v1/status',async c=>{
  const auth=await authenticate(c);
  if(!auth) return error(c,401,'unauthorized','Invalid, expired or revoked token.');
  return c.json({linked:true,deviceId:auth.deviceId,enabled:true});
});
api.get('/api/v1/status/:deviceId',async c=>{
  const device=c.req.param('deviceId');
  if(!validDevice(device)||!(await owner(c,device))) return error(c,403,'device_unauthorized','Device ownership is required.');
  const sub=await subscription(c.env,device);
  let linked=!!(await c.env.STORE.get(`active:${device}`));
  if(!linked && !(await c.env.STORE.get(`legacy-disabled:${device}`)) && Date.now()<Date.parse(c.env.LEGACY_TOKEN_MIGRATION_UNTIL)) linked=!!(await c.env.SUBSCRIPTIONS_KV.get(`devtoken:${device}`));
  return c.json({linked,registered:!!sub?.enabled,pairingPending:!!(await c.env.STORE.get(`pairdev:${device}`))});
});
api.post('/api/v1/notify',async c=>{
  const auth=await authenticate(c);
  if(!auth) return error(c,401,'unauthorized','Invalid, expired or revoked token.');
  const body=await c.req.json();
  const {type,eventId,date,message}=body;
  if(!VALID_TYPES.has(type)||typeof eventId!=='string'||!/^[-\w:.]{1,160}$/.test(eventId)||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||typeof message!=='string'||!message.trim()||message.length>800) return error(c,400,'invalid_event','Valid type, eventId, date and message (maximum 800 characters) are required.');
  const device=auth.deviceId, key=`notify:${device}:${eventId}`;
  const previous=await c.env.STORE.get(key);
  if(previous?.status==='sent') return c.json({success:true,already_processed:true});
  if(previous?.status==='pending'||previous?.status==='uncertain') return error(c,409,'delivery_uncertain','Push acceptance is uncertain; this event will not be resent automatically.');
  const budget=`notify-budget:${device}:${Math.floor(Date.now()/60000)}`;
  const used=await c.env.STORE.get<number>(budget)||0;
  if(used>=10) {c.header('Retry-After','60');return error(c,429,'rate_limited','Notification rate exceeded.');}
  const stored=await subscription(c.env,device);
  if(!stored) return error(c,404,'subscription_unavailable','Reconnect the phone.');
  if(!stored.enabled) return error(c,410,'subscription_expired','Reconnect the phone.');
  if(!(await validSubscription(stored.subscription))) return error(c,410,'subscription_invalid','Reconnect the phone.');
  await c.env.STORE.put(budget,used+1,120);
  // Persist before external effect: a crash must not cause duplicate sends.
  await c.env.STORE.put(key,{status:'pending',updatedAt:now()},EVENT_TTL);
  const payload={type,eventId,date,message,timestamp:now()};
  let response:Response;
  try { response=await sendWebPush(stored.subscription,payload,c.env); }
  catch {
    await c.env.STORE.put(key,{status:'uncertain',updatedAt:now()},EVENT_TTL);
    console.warn(JSON.stringify({event:'phone_notification',eventId,type,status:'delivery_uncertain'}));
    return error(c,504,'delivery_uncertain','Push service could not confirm acceptance.');
  }
  await response.body?.cancel();
  if(response.status===404||response.status===410) {
    stored.enabled=false;stored.updatedAt=now();
    await c.env.STORE.put(`sub:${device}`,stored);
    await c.env.SUBSCRIPTIONS_KV.put(`sub:${device}`,JSON.stringify(stored));
    await revoke(c.env,device);
    await c.env.STORE.delete(key);
    return error(c,410,'subscription_expired','Phone subscription expired. Reconnect and pair again.');
  }
  if(!response.ok) {
    await c.env.STORE.delete(key);
    console.warn(JSON.stringify({event:'phone_notification',eventId,type,status:response.status,category:'push_rejected'}));
    if(response.status===429){c.header('Retry-After','60');return error(c,429,'rate_limited','Push service rate limited the request.');}
    return error(c,response.status>=500?503:502,'push_rejected','Push service rejected the notification.');
  }
  await c.env.STORE.put(key,{status:'sent',updatedAt:now()},EVENT_TTL);
  console.log(JSON.stringify({event:'phone_notification',eventId,type,status:'accepted'}));
  return c.json({success:true});
});

// Single low-volume coordinator serializes critical operations across requests/restarts.
export class NotificationCoordinator {
  constructor(private state: DurableObjectState, private env: Bindings) {
    state.storage.sql.exec('CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER)');
  }
  private store():Store {
    const sql=this.state.storage.sql;
    return {
      get:async <T>(key:string):Promise<T|null>=>{
        const row=sql.exec<{value:string;expires:number|null}>('SELECT value, expires FROM records WHERE key = ?',key).toArray()[0];
        if(!row || (row.expires!==null && row.expires<=Date.now())) return null;
        return JSON.parse(row.value);
      },
      put:async(key,value,ttl)=>{sql.exec('INSERT OR REPLACE INTO records (key,value,expires) VALUES (?,?,?)',key,JSON.stringify(value),ttl?Date.now()+ttl*1000:null);},
      delete:async(key)=>{sql.exec('DELETE FROM records WHERE key = ?',key);}
    };
  }
  async fetch(request:Request):Promise<Response> {
    return this.state.blockConcurrencyWhile(async()=>{
      this.state.storage.sql.exec('DELETE FROM records WHERE expires IS NOT NULL AND expires <= ?',Date.now());
      if(!(await this.state.storage.getAlarm())) await this.state.storage.setAlarm(Date.now()+3600000);
      return api.fetch(request,{...this.env,STORE:this.store()});
    });
  }
  async alarm(){this.state.storage.sql.exec('DELETE FROM records WHERE expires IS NOT NULL AND expires <= ?',Date.now());await this.state.storage.setAlarm(Date.now()+3600000);}
}
const app=new Hono<{Bindings:Bindings}>();
app.all('*',async c=>{
  if(c.req.path==='/api/v1/health'||c.req.path==='/api/v1/config'||c.req.method==='OPTIONS') return api.fetch(c.req.raw,c.env);
  if(!c.env.COORDINATOR) return error(c,503,'temporarily_unavailable','Notification service unavailable.');
  try {return await c.env.COORDINATOR.get(c.env.COORDINATOR.idFromName('production-v1')).fetch(c.req.raw);}
  catch {return error(c,503,'temporarily_unavailable','Notification service unavailable.');}
});
export default app;
