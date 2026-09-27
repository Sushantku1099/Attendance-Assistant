import { StorageManager } from '../shared/storage';
import { AppSettings, LogEntry } from '../shared/types';

class PopupManager {
  private automationToggle = document.getElementById('automationToggle') as HTMLInputElement;
  private punchInTime = document.getElementById('punchInTime') as HTMLInputElement;
  private punchOutTime = document.getElementById('punchOutTime') as HTMLInputElement;
  private saveScheduleBtn = document.getElementById('saveScheduleBtn') as HTMLButtonElement;
  
  private logsList = document.getElementById('logsList') as HTMLUListElement;
  private refreshLogsBtn = document.getElementById('refreshLogsBtn') as HTMLButtonElement;
  private todayStatus = document.getElementById('todayStatus') as HTMLDivElement;

  constructor() {
    this.init();
  }

  async init() {
    await this.loadSettings();
    await this.loadLogs();
    this.updateTodayStatus();
    chrome.runtime.sendMessage({type:'GET_PHONE_STATUS'},response=>{
      const el=document.getElementById('phoneState');
      if(el)el.textContent=`Phone: ${chrome.runtime.lastError?'ERROR':response?.valid?'CONNECTED':response?.state==='ERROR'?'ERROR':'NOT CONNECTED / AUTH REQUIRED'}`;
    });
    this.bindEvents();
  }

  private async loadSettings() {
    const settings = await StorageManager.getSettings();
    this.automationToggle.checked = settings.automationEnabled;
    const label=document.getElementById('automationState');if(label)label.textContent=`Automation: ${settings.automationEnabled?'ON':'OFF'}`;
    this.punchInTime.value = settings.punchInTime;
    this.punchOutTime.value = settings.punchOutTime;
  }

  private bindEvents() {
    this.automationToggle.addEventListener('change', async () => {
      const settings = await StorageManager.getSettings();
      settings.automationEnabled = this.automationToggle.checked;
      await StorageManager.setSettings(settings);
      this.notifyBackground(true);
    });

    this.saveScheduleBtn.addEventListener('click', async () => {
      const settings = await StorageManager.getSettings();
      settings.punchInTime = this.punchInTime.value;
      settings.punchOutTime = this.punchOutTime.value;
      await StorageManager.setSettings(settings);
      
      const originalText = this.saveScheduleBtn.textContent;
      this.saveScheduleBtn.textContent = 'Saved!';
      setTimeout(() => this.saveScheduleBtn.textContent = originalText, 2000);
      
      this.notifyBackground();
    });

    this.refreshLogsBtn.addEventListener('click', () => {
      this.loadLogs();
      this.updateTodayStatus();
    });
  }

  private notifyBackground(andUpdateStatus = false) {
    chrome.runtime.sendMessage({ type: 'SCHEDULE_UPDATED' }, () => {
      if (andUpdateStatus) {
        this.updateTodayStatus();
      }
    });
  }

  private async loadLogs() {
    const logs = await StorageManager.getLogs();
    this.logsList.innerHTML = '';
    const last=document.getElementById('lastAction');if(last)last.textContent=logs[0]?`Last Action: ${logs[0].date} ${logs[0].action} ${logs[0].status}`:'Last Action: none';
    
    logs.slice(0, 50).forEach(log => {
      const li = document.createElement('li');
      const time = new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const title=document.createElement('strong');
      title.textContent=`${log.action} - ${log.status}`;
      const detail=document.createElement('div');
      detail.textContent=`${log.date} ${time} | ${log.reason}`;
      li.append(title,detail);
      this.logsList.appendChild(li);
    });
  }

  // Exposed for testing
  public async updateTodayStatus() {
    const settings = await StorageManager.getSettings();
    if (!settings.automationEnabled) {
      this.todayStatus.textContent = 'Automation Disabled';
      this.todayStatus.className = 'status-badge unknown';
      return;
    }

    this.todayStatus.textContent = 'Checking dashboard...';
    this.todayStatus.className = 'status-badge checking';

    const status = await this.queryBackgroundStatus();
    
    if (status !== 'UNKNOWN') {
      const s = status.toLowerCase();
      this.todayStatus.textContent = status.replace('_', ' ');
      this.todayStatus.className = `status-badge ${s}`;
    } else {
      this.todayStatus.textContent = 'Dashboard unavailable';
      this.todayStatus.className = 'status-badge unknown';
    }
  }

  private queryBackgroundStatus(): Promise<string> {
    return new Promise(resolve => {
      const timer=setTimeout(()=>resolve('UNKNOWN'),20000);
      chrome.runtime.sendMessage({ type: 'GET_TODAY_STATUS' }, (response) => {
        clearTimeout(timer);
        const label=document.getElementById('dashboardState');if(label)label.textContent=`Dashboard: ${response?.dashboard || 'UNAVAILABLE'}`;
        if (chrome.runtime.lastError || !response || response.status === 'UNKNOWN') {
          resolve('UNKNOWN');
        } else {
          resolve(response.status);
        }
      });
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  new PopupManager();
});

export { PopupManager };
