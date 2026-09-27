self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())await caches.delete(key);
  await clients.claim();
})()));
self.addEventListener('fetch',event=>{
  if(event.request.method==='GET')event.respondWith(fetch(event.request,{cache:'no-store'}).catch(()=>{
    if(event.request.mode==='navigate')return new Response('<!doctype html><title>Offline</title><h1>You are offline</h1><p>Reconnect to the internet and reopen Attendance Assistant. Your push subscription has not been removed.</p>',{status:503,headers:{'Content-Type':'text/html','Cache-Control':'no-store'}});
    return Response.error();
  }));
});
self.addEventListener('push',event=>{
  let data={};
  try {const parsed=event.data?.json();if(parsed&&typeof parsed==='object')data=parsed;}catch{ /* fallback, never log payload */ }
  const message=typeof data.message==='string'&&data.message.trim()?data.message.slice(0,800):'Attendance Assistant has an update. Open your extension for details.';
  event.waitUntil(self.registration.showNotification('Attendance Assistant',{
    body:message,icon:'./icon.png',badge:'./icon.png',
    ...(typeof data.eventId==='string'?{tag:data.eventId.slice(0,160),renotify:false}:{}),
    data:{url:self.registration.scope}
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  // Ignore URLs in payloads: notifications may only open this PWA's scope.
  const scope=self.registration.scope;
  event.waitUntil((async()=>{
    const windows=await clients.matchAll({type:'window',includeUncontrolled:true});
    const existing=windows.find(client=>client.url.startsWith(scope));
    if(existing)return existing.focus();
    return clients.openWindow(scope);
  })());
});
