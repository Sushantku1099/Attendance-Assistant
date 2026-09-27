import { DatabaseSync } from 'node:sqlite';
import app,{NotificationCoordinator} from '../src/index';
import type { Bindings } from '../src/types';
// Fixed public P-256 test vector (generator point, scalar 1). Never production credentials.
export const PUBLIC=Buffer.from('046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5','hex').toString('base64url');
export const PRIVATE=Buffer.concat([Buffer.alloc(31),Buffer.from([1])]).toString('base64url');
export const DEVICE='test-device-123';
export const OWNER='a'.repeat(64);
export const SUB={endpoint:'https://fcm.googleapis.com/fcm/send/test-only',expirationTime:null,keys:{p256dh:PUBLIC,auth:Buffer.alloc(16,1).toString('base64url')}};
export const EVENT={type:'PUNCH_IN_SUCCESS',eventId:'2026-09-21:PUNCH_IN_SUCCESS',date:'2026-09-21',message:'Test notification.'};
export function harness() {
  const db=new DatabaseSync(':memory:');
  const legacy=new Map<string,string>();
  let alarm:number|null=null, queue=Promise.resolve();
  const state:any={storage:{sql:{exec:(sql:string,...args:any[])=>{
    const stmt=db.prepare(sql);return {toArray:()=>stmt.all(...args)};
  }},getAlarm:async()=>alarm,setAlarm:async(n:number)=>{alarm=n;}},blockConcurrencyWhile:(callback:any)=>{
    const work=queue.then(callback);queue=work.then(()=>{},()=>{});return work;
  }};
  // exec performs mutations eagerly, matching Durable Object SQL cursors.
  state.storage.sql.exec=(sql:string,...args:any[])=>{const stmt=db.prepare(sql);const rows=stmt.all(...args);return {toArray:()=>rows};};
  const env:any={VAPID_PUBLIC_KEY:PUBLIC,VAPID_PRIVATE_KEY:PRIVATE,VAPID_SUBJECT:'mailto:test@example.com',APP_AUTH_TOKEN:'test-placeholder',ALLOWED_ORIGINS:'https://phone.example,chrome-extension://test',LEGACY_TOKEN_MIGRATION_UNTIL:'2099-01-01T00:00:00Z',SUBSCRIPTIONS_KV:{
    get:async(k:string)=>legacy.get(k)||null,put:async(k:string,v:string)=>{legacy.set(k,v);},delete:async(k:string)=>{legacy.delete(k);}
  }};
  let coordinator=new NotificationCoordinator(state,env);
  env.COORDINATOR={idFromName:()=>({}),get:()=>coordinator};
  const request=(route:string,body?:any,token?:string,headers:Record<string,string>={})=>{
    const init:any={method:body===undefined?'GET':'POST',headers:{Origin:'https://phone.example','CF-Connecting-IP':'192.0.2.1',...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:`Bearer ${token}`} :{}),...headers}};
    if(body!==undefined)init.body=typeof body==='string'?body:JSON.stringify(body);
    return app.request('/api/v1/'+route,init,env);
  };
  const read=(key:string)=>{const row=db.prepare('SELECT value FROM records WHERE key=?').get(key) as any;return row?JSON.parse(row.value):null;};
  const write=(key:string,value:any)=>{db.prepare('INSERT OR REPLACE INTO records (key,value,expires) VALUES (?,?,NULL)').run(key,JSON.stringify(value));};
  const register=async()=>{
    const claim=await request('device/claim',{deviceId:DEVICE,deviceToken:OWNER},undefined);
    if(claim.status!==200)throw Error('fixture claim failed');
    const res=await request('register',{deviceId:DEVICE,subscription:SUB,vapidPublicKey:PUBLIC},OWNER);
    if(res.status!==200)throw Error('fixture registration failed');
  };
  const pair=async()=>{const res=await request('pair',{deviceId:DEVICE},OWNER);return (await res.json()).pairingCode;};
  const link=async()=>{const code=await pair();const res=await request('link',{pairingCode:code});return (await res.json()).extensionToken;};
  return {env:env as Bindings,request,register,pair,link,legacy,read,write,db,restart:()=>{coordinator=new NotificationCoordinator(state,env);},alarm:()=>coordinator.alarm()};
}
