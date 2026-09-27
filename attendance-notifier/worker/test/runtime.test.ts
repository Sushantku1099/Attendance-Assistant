import {it,expect} from 'vitest';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {PUBLIC,PRIVATE,SUB,DEVICE,OWNER,EVENT} from './helpers';
it('real Workers runtime: durable concurrency, restart, token revocation and preserved crypto',async()=>{
  const bundle=await build({entryPoints:['src/index.ts'],bundle:true,format:'esm',platform:'browser',write:false});
  let pushes=0;
  const options=convertV4MiniflareOptions({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2024-03-20',compatibilityFlags:['nodejs_compat'],kvNamespaces:['SUBSCRIPTIONS_KV'],durableObjects:{COORDINATOR:{className:'NotificationCoordinator',useSQLite:true}},bindings:{VAPID_PUBLIC_KEY:PUBLIC,VAPID_PRIVATE_KEY:PRIVATE,VAPID_SUBJECT:'mailto:test@example.com',APP_AUTH_TOKEN:'fake-only',ALLOWED_ORIGINS:'https://phone.example',LEGACY_TOKEN_MIGRATION_UNTIL:'2099-01-01'},outboundService:async()=>{pushes++;return new Response('',{status:201});}} as any);
  const mf=new Miniflare(options);
  const request=(route:string,body:any,token?:string)=>mf.dispatchFetch('https://worker.example/api/v1/'+route,{method:'POST',headers:{Origin:'https://phone.example','Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
  try {
    expect((await request('device/claim',{deviceId:DEVICE,deviceToken:OWNER})).status).toBe(200);
    expect((await request('register',{deviceId:DEVICE,subscription:SUB,vapidPublicKey:PUBLIC},OWNER)).status).toBe(200);
    const pair=await (await request('pair',{deviceId:DEVICE},OWNER)).json() as any;
    const results=await Promise.all([request('link',{pairingCode:pair.pairingCode}),request('link',{pairingCode:pair.pairingCode})]);
    expect(results.map(r=>r.status).sort()).toEqual([200,403]);
    const {extensionToken}=await results.find(r=>r.status===200)!.json() as any;
    const sent=await Promise.all([request('notify',EVENT,extensionToken),request('notify',EVENT,extensionToken)]);
    expect(sent.map(r=>r.status)).toEqual([200,200]);expect(pushes).toBe(1);
    await mf.setOptions(options);
    expect((await request('notify',EVENT,extensionToken)).status).toBe(200);expect(pushes).toBe(1);
    expect((await request('unlink',{},extensionToken)).status).toBe(200);
    expect((await request('notify',EVENT,extensionToken)).status).toBe(401);
  } finally {await mf.dispose();}
},30000);
