import { PushClient } from '../shared/push-client';
import { NotificationEvent } from '../shared/types';
import { DateUtils } from '../shared/date-utils';

export class NotificationService {
  private static async notify(type: NotificationEvent['type'], message: string, date=DateUtils.getTodayString(), suffix=''): Promise<void> {
    const event: NotificationEvent={eventId:`${date}:${type}${suffix?':'+suffix:''}`,type,date,message};
    // Desktop errors and phone errors are independently contained.
    try {
      const key=`desktop:${event.eventId}`;
      const stored=await chrome.storage.local.get(key);
      if(!stored[key]) {
        await chrome.storage.local.set({[key]:Date.now()});
        await chrome.notifications.create(event.eventId,{type:'basic',iconUrl:chrome.runtime.getURL('icon.png'),title:'Attendance Assistant',message,priority:2});
      }
    } catch {console.warn(JSON.stringify({event:'desktop_notification',eventId:event.eventId,status:'FAILED'}));}
    console.log(JSON.stringify({event:'push_dispatch',type:event.type,eventId:event.eventId,status:'sending'}));
    try {
      await PushClient.sendNotification(event);
      console.log(JSON.stringify({event:'push_dispatch',type:event.type,eventId:event.eventId,status:'completed'}));
    } catch {
      console.warn(JSON.stringify({event:'push_dispatch',type:event.type,eventId:event.eventId,status:'failed'}));
    }
  }
  static notifySuccess(message:string,isPunchIn:boolean,date?:string):Promise<void>{return this.notify(isPunchIn?'PUNCH_IN_SUCCESS':'PUNCH_OUT_SUCCESS',message,date);}
  static notifySkipped(type:'SKIPPED_HOLIDAY'|'SKIPPED_LEAVE'|'SKIPPED_ALREADY_DONE',message:string,date?:string):Promise<void>{return this.notify(type,message,date);}
  static notifyFailure(type:'ACTION_FAILED'|'UNKNOWN_DATE'|'UNKNOWN_STATE'|'WEBSITE_UNAVAILABLE'|'DASHBOARD_UNAVAILABLE'|'LOGIN_REQUIRED',message:string,date?:string):Promise<void>{return this.notify(type,message,date);}
  static sendDiagnostic():Promise<void>{return this.notify('TEST_NOTIFICATION','Production verification: extension notification pipeline.',DateUtils.getTodayString(),crypto.randomUUID());}
}
