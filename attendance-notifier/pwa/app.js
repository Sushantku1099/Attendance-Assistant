const API_BASE = 'https://attendance-notifier.sushant1892004.workers.dev/api/v1';
const el = id => document.getElementById(id);
let subscriptionBusy = false;
let pairingInterval;
let polling = false;
function getDeviceId() {
  let id = localStorage.getItem('deviceId');
  if (!id) { id = crypto.randomUUID(); localStorage.setItem('deviceId', id); }
  return id;
}
function deviceToken() {
  let token = localStorage.getItem('deviceCredential');
  if (!token) { token = Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join(''); localStorage.setItem('deviceCredential',token); }
  return token;
}
async function request(route, body, authenticated = true) {
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),10000);
  try {
    const response = await fetch(`${API_BASE}${route}`, {
      method: body === undefined ? 'GET' : 'POST', cache:'no-store', signal:controller.signal,
      headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(authenticated?{Authorization:`Bearer ${deviceToken()}`}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})
    });
    const data = await response.json();
    if(!response.ok) throw new Error(data.message || 'Request failed. Please try again.');
    return data;
  } catch(err) {
    if(err.name==='AbortError'||err instanceof TypeError) throw new Error('Connection unavailable. Please reconnect to the internet and retry.');
    throw err;
  } finally {clearTimeout(timer);}
}
function urlBase64ToUint8Array(value) {
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{87}$/.test(value)) throw new Error('Invalid push configuration');
  return Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
}
async function currentPublicKey() {
  const {vapidPublicKey}=await request('/config',undefined,false);
  const bytes=urlBase64ToUint8Array(vapidPublicKey);
  if(bytes.length!==65||bytes[0]!==4) throw new Error('Invalid push configuration');
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  el('key-fingerprint').textContent=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
  return vapidPublicKey;
}
function showError(message){el('error-message').textContent=message;el('error-message').style.display='block';}
function connection(connected, message) {
  el('connection-status').textContent=message||(connected?'Connected':'Not connected');
  el('connection-status').className=`status-badge ${connected?'connected':'disconnected'}`;
  el('enable-btn').style.display=connected?'none':'block';
  el('reconnect-btn').style.display=connected?'block':'none';
  el('pairing-section').style.display=connected?'block':'none';
}
function linked(value) {
  el('extension-status').textContent=value?'Linked':'Not linked';
  el('extension-status').className=`status-badge ${value?'connected':'disconnected'}`;
  el('unlink-btn').style.display=value?'block':'none';
}
async function registration() {
  if(!('serviceWorker' in navigator)||!('Notification' in window)) throw new Error('Push notifications are not supported in this browser.');
  await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});
  let timer;
  try {return await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Service worker is not ready. Reload and retry.')),10000);})]);}
  finally{clearTimeout(timer);}
}
async function claim(existing) {
  const result=await request('/device/claim',{deviceId:getDeviceId(),deviceToken:deviceToken(),subscription:existing},false);
  if(result.success!==true) throw new Error('Could not verify this device.');
}
async function checkStatus() {
  if(subscriptionBusy) return;
  try {
    const reg=await registration();
    el('permission-status').textContent=Notification.permission;
    const key=await currentPublicKey();
    const sub=await reg.pushManager.getSubscription();
    if(!sub||Notification.permission!=='granted') {connection(false);linked(false);return;}
    await claim(sub);
    const status=await request(`/status/${getDeviceId()}`);
    const matches=sub.options.applicationServerKey && Array.from(new Uint8Array(sub.options.applicationServerKey)).join()===Array.from(urlBase64ToUint8Array(key)).join();
    connection(!!matches&&status.registered, matches?undefined:'Reconnect required');
    linked(status.linked);
  } catch(err) {connection(false,'Connection unverified');showError(err.message);}
}
async function subscribe() {
  if(subscriptionBusy)return;
  subscriptionBusy=true;
  clearInterval(pairingInterval);
  el('enable-btn').disabled=el('reconnect-btn').disabled=true;
  el('error-message').style.display='none';
  try {
    if(!('Notification' in window)) throw new Error('Notifications are not supported.');
    const permission=await Notification.requestPermission();
    el('permission-status').textContent=permission;
    if(permission!=='granted')throw new Error('Allow notifications in browser settings before reconnecting.');
    const reg=await registration();
    const existing=await reg.pushManager.getSubscription();
    // Upgrade ownership before destroying the old proof; never revoke the existing link on startup.
    await claim(existing);
    if(existing && !(await existing.unsubscribe()))throw new Error('Could not remove the old subscription. Please retry.');
    if(await reg.pushManager.getSubscription())throw new Error('Previous subscription is still active.');
    const key=await currentPublicKey();
    const subscription=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(key)});
    const receipt=await request('/register',{deviceId:getDeviceId(),subscription,vapidPublicKey:key});
    if(receipt.success!==true||receipt.deviceId!==getDeviceId()||receipt.vapidPublicKey!==key)throw new Error('Server registration was not confirmed.');
    connection(true);linked(false);
    await generatePairingCode();
  } catch(err){connection(false);showError(err.message);}
  finally {subscriptionBusy=false;el('enable-btn').disabled=el('reconnect-btn').disabled=false;}
}
async function generatePairingCode() {
  clearInterval(pairingInterval);
  const btn=el('generate-pair-btn');btn.disabled=true;
  try {
    const data=await request('/pair',{deviceId:getDeviceId()});
    el('pairing-code').textContent=data.pairingCode;
    const expires=Date.now()+data.expiresIn*1000;
    const tick=async()=>{
      const seconds=Math.max(0,Math.ceil((expires-Date.now())/1000));
      el('pairing-expires').textContent=seconds?`Expires in ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`:'Code expired. Generate a new code.';
      if(!seconds){clearInterval(pairingInterval);el('pairing-code').textContent='------';return;}
      if(polling)return;
      polling=true;
      try {const status=await request(`/status/${getDeviceId()}`);linked(status.linked);if(status.linked&&!status.pairingPending){clearInterval(pairingInterval);el('pairing-code').textContent='Linked';el('pairing-expires').textContent='Notifications are automatic.';}}
      catch{showError('Unable to check pairing. Check your connection.');}
      finally{polling=false;}
    };
    pairingInterval=setInterval(tick,5000);
    el('pairing-expires').textContent='Expires in 5 minutes';
  } catch(err){showError(err.message);}
  finally{btn.disabled=false;}
}
async function unlink() {
  el('unlink-btn').disabled=true;
  try {
    const result=await request('/unlink',{deviceId:getDeviceId()});
    if(result.success!==true)throw new Error('Unlink was not confirmed.');
    clearInterval(pairingInterval);linked(false);el('pairing-code').textContent='------';
  } catch(err){showError(err.message);}
  finally{el('unlink-btn').disabled=false;}
}
el('enable-btn').addEventListener('click',subscribe);
el('reconnect-btn').addEventListener('click',subscribe);
el('generate-pair-btn').addEventListener('click',generatePairingCode);
el('unlink-btn').addEventListener('click',unlink);
window.addEventListener('online',checkStatus);
window.addEventListener('offline',()=>connection(false,'Offline — connection unverified'));
checkStatus();
