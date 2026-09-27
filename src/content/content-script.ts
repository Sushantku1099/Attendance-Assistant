import { PageObserver } from './page-observer';
import { AttendanceDetector } from './attendance-detector';

const observer = new PageObserver();

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (request.type === 'GET_STATE') {
    const state = observer.getCurrentState();
    sendResponse(state);
    return true;
  }
  
  if (request.type === 'PERFORM_ACTION') {
    const state = observer.getCurrentState();
    const success = state.readiness === 'DASHBOARD_READY' && state.todayDate === request.expectedDate && state.calendarStatus === 'WORKING_DAY' && AttendanceDetector.performAction(request.expectedState);
    sendResponse({ success });
    return true;
  }
});

// Start observing immediately when injected
observer.start(() => {
  // Routine DOM observation must not generate notifications or noisy logs.
});
