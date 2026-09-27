import { AttendanceDetector } from './attendance-detector';
import { CalendarDetector } from './calendar-detector';

export class PageObserver {
  private observer: MutationObserver | null = null;
  private isDetecting = false;

  start(onStateChange: () => void) {
    if (this.observer) return;

    this.observer = new MutationObserver(() => {
      if (this.isDetecting) return;
      this.isDetecting = true;
      
      // Debounce slightly to allow React to finish rendering
      setTimeout(() => {
        onStateChange();
        this.isDetecting = false;
      }, 500);
    });

    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true
    });
  }

  stop() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  }

  getCurrentState() {
    const login = /\/(login|sign-in|signin|auth)(\/|$)/i.test(location.pathname) || !!document.querySelector('input[type="password"]');
    const shell = !!document.querySelector('h3') && !!document.querySelector('h2');
    const readiness = login ? 'LOGIN_REQUIRED' : shell ? 'DASHBOARD_READY' : 'PAGE_LOADING';
    const {status: calendarStatus, date: todayDate} = CalendarDetector.detectDay();
    const actionState = AttendanceDetector.detectState();
    
    return {
      readiness,
      calendarStatus,
      actionState,
      todayDate
    };
  }
}
