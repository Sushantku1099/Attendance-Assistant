export type DashboardStatus = 'TAB_NOT_FOUND' | 'TAB_OPENING' | 'PAGE_LOADING' | 'LOGIN_REQUIRED' | 'DASHBOARD_READY' | 'DASHBOARD_UNAVAILABLE';
export type DashboardResult = {status:DashboardStatus; reason:string; tab?:chrome.tabs.Tab; state?:any};
declare const __ATTENDANCE_DASHBOARD_URL__: string;
const dashboardUrl = __ATTENDANCE_DASHBOARD_URL__;
const attendancePattern = `${new URL(dashboardUrl).origin}/*`;
export class Dashboard {
  private static preparing: Promise<DashboardResult> | undefined;
  static prepare(): Promise<DashboardResult> {
    if (!this.preparing) this.preparing=this.prepareOnce().finally(()=>{this.preparing=undefined;});
    return this.preparing;
  }
  private static async status(status:DashboardStatus,reason:string,tab?:chrome.tabs.Tab,state?:any):Promise<DashboardResult>{
    console.log(JSON.stringify({event:status,reason}));
    try {await chrome.storage.local.set({dashboardStatus:{status,reason,timestamp:Date.now()}});}catch{/* diagnostic only */}
    return {status,reason,tab,state};
  }
  private static login(url=''){return /\/(login|sign-in|signin|auth)(\/|\?|$)/i.test(url);}
  private static async prepareOnce():Promise<DashboardResult>{
    console.log(JSON.stringify({event:'DASHBOARD_PREPARING'}));
    let tab:chrome.tabs.Tab|undefined;
    try {
      const tabs=await chrome.tabs.query({url:attendancePattern});
      tab=tabs.find(t=>t.url?.replace(/\/$/,'')===dashboardUrl)||tabs[0];
      if (!tab) {
        await this.status('TAB_NOT_FOUND','no_attendance_tab');
        await this.status('TAB_OPENING','creating_background_dashboard');
        tab=await chrome.tabs.create({url:dashboardUrl,active:false});
      } else if(this.login(tab.url)) return this.status('LOGIN_REQUIRED','manual_login_required',tab);
      else if(tab.url && tab.url.replace(/\/$/,'')!==dashboardUrl) tab=await chrome.tabs.update(tab.id!,{url:dashboardUrl});
      if(!tab?.id)return this.status('TAB_NOT_FOUND','tab_creation_failed');
      const deadline=Date.now()+15000;
      let reason='content_script_unavailable';
      let reloaded=false;
      for(let attempt=0;attempt<5 && Date.now()<deadline;attempt++){
        if(chrome.tabs.get)tab=await chrome.tabs.get(tab.id!);
        if(this.login(tab.url))return this.status('LOGIN_REQUIRED','manual_login_required',tab);
        let timer:ReturnType<typeof setTimeout>|undefined;
        try {
          const state:any=await Promise.race([chrome.tabs.sendMessage(tab.id!,{type:'GET_STATE'}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('state_timeout')),Math.min(2500,deadline-Date.now()));})]);
          if(state?.readiness==='LOGIN_REQUIRED')return this.status('LOGIN_REQUIRED','manual_login_required',tab);
          // Legacy responders still expose the three state fields; new responders explicitly signal shell readiness.
          if(state && (state.readiness==='DASHBOARD_READY' || (!state.readiness && 'calendarStatus' in state)))return this.status('DASHBOARD_READY','content_script_ready',tab,state);
          reason=state?.readiness==='PAGE_LOADING'?'dashboard_still_loading':'invalid_state_response';
        }catch {
          reason='content_script_unavailable';
          if(!reloaded && tab.status==='complete' && chrome.tabs.reload){
            reloaded=true;await chrome.tabs.reload(tab.id!);
          }
        }
        finally{if(timer)clearTimeout(timer);}
        await this.status('PAGE_LOADING',reason,tab);
        if(attempt<4)await new Promise(resolve=>setTimeout(resolve,500));
      }
      return this.status('DASHBOARD_UNAVAILABLE',reason,tab);
    }catch{return this.status(tab?'DASHBOARD_UNAVAILABLE':'TAB_NOT_FOUND',tab?'tab_closed_or_unavailable':'tab_open_failed',tab);}
  }
}
