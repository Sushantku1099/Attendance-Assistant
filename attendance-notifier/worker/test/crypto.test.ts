import {it,expect,vi,afterEach} from 'vitest';
import {createPublicKey,verify,hkdfSync,createECDH,createDecipheriv} from 'node:crypto';
import {createVapidJwt,encryptPayload,sendWebPush} from '../src/web-push';
import {PUBLIC,PRIVATE,SUB} from './helpers';
afterEach(()=>{vi.unstubAllGlobals();});
it('VAPID JWT imports P-256 JWK and signs verifiable ES256 with correct audience/subject/expiry',async()=>{
  const jwt=await createVapidJwt(SUB.endpoint,'mailto:test@example.com',PUBLIC,PRIVATE);
  const [header,payload,sig]=jwt.split('.');
  expect(JSON.parse(Buffer.from(header,'base64url').toString())).toEqual({alg:'ES256',typ:'JWT'});
  const claims=JSON.parse(Buffer.from(payload,'base64url').toString());expect(claims.aud).toBe('https://fcm.googleapis.com');expect(claims.sub).toBe('mailto:test@example.com');expect(claims.exp-Date.now()/1000).toBeGreaterThan(43000);
  const point=Buffer.from(PUBLIC,'base64url');
  const key=createPublicKey({key:{kty:'EC',crv:'P-256',x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url')},format:'jwk'});
  expect(verify('sha256',Buffer.from(`${header}.${payload}`),{key,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url'))).toBe(true);
});
it.each([['bad',PRIVATE],[PUBLIC,'bad']])('invalid key lengths fail without exposing values',async(pub,priv)=>{await expect(createVapidJwt(SUB.endpoint,'mailto:test@example.com',pub,priv)).rejects.toThrow(/Invalid VAPID/);});
it('mismatched public/private key cannot yield a valid signature for the public key',async()=>{
  const other=Buffer.alloc(32);other[31]=2;
  let jwt;
  try{jwt=await createVapidJwt(SUB.endpoint,'mailto:test@example.com',PUBLIC,other.toString('base64url'));}catch{return;}
  const [a,b,sig]=jwt.split('.');const p=Buffer.from(PUBLIC,'base64url');const key=createPublicKey({key:{kty:'EC',crv:'P-256',x:p.subarray(1,33).toString('base64url'),y:p.subarray(33).toString('base64url')},format:'jwk'});
  expect(verify('sha256',Buffer.from(`${a}.${b}`),{key,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url'))).toBe(false);
});
it('RFC 8291 derivation and RFC 8188 framing decrypt with independent Node crypto implementation',async()=>{
  const payload=JSON.stringify({message:'Hello phone 😀',eventId:'fixture'});
  const {body}=await encryptPayload(SUB,payload),frame=Buffer.from(body);
  const salt=frame.subarray(0,16);expect(frame.readUInt32BE(16)).toBe(4096);expect(frame[20]).toBe(65);
  const sender=frame.subarray(21,86);expect(sender[0]).toBe(4);
  const receiver=createECDH('prime256v1');receiver.setPrivateKey(Buffer.from(PRIVATE,'base64url'));
  const shared=receiver.computeSecret(sender);
  const ikm=hkdfSync('sha256',shared,Buffer.from(SUB.keys.auth,'base64url'),Buffer.concat([Buffer.from('WebPush: info\0'),Buffer.from(PUBLIC,'base64url'),sender]),32);
  const cek=hkdfSync('sha256',Buffer.from(ikm),salt,Buffer.from('Content-Encoding: aes128gcm\0'),16);
  const nonce=hkdfSync('sha256',Buffer.from(ikm),salt,Buffer.from('Content-Encoding: nonce\0'),12);
  const encrypted=frame.subarray(86),decipher=createDecipheriv('aes-128-gcm',Buffer.from(cek),Buffer.from(nonce));decipher.setAuthTag(encrypted.subarray(-16));
  const clear=Buffer.concat([decipher.update(encrypted.subarray(0,-16)),decipher.final()]);expect(clear[clear.length-1]).toBe(2);expect(clear.subarray(0,-1).toString()).toBe(payload);
});
it('push uses configured key, bounded timeout, no redirects, and aes128gcm',async()=>{
  const fetch=vi.fn().mockResolvedValue(new Response('',{status:201}));vi.stubGlobal('fetch',fetch);
  await sendWebPush(SUB,{message:'test'},{VAPID_PUBLIC_KEY:PUBLIC,VAPID_PRIVATE_KEY:PRIVATE,VAPID_SUBJECT:'mailto:test@example.com'} as any);
  const options=fetch.mock.calls[0][1];expect(options.headers['Content-Encoding']).toBe('aes128gcm');expect(options.headers.Authorization.endsWith(`k=${PUBLIC}`)).toBe(true);expect(options.redirect).toBe('manual');expect(options.signal).toBeInstanceOf(AbortSignal);
});
