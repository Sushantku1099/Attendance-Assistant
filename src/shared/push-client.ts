import { NotificationEvent } from './types';
const API_BASE = 'https://attendance-notifier.sushant1892004.workers.dev/api/v1';
const TIMEOUT_MS = 8000;

export class PushClient {
  static async sendNotification(event: NotificationEvent): Promise<void> {
    let category = 'FAILED_NETWORK', httpStatus: number | undefined;
    try {
      const data = await chrome.storage.local.get(['extensionToken', 'phoneUnlinkPending']);
      if (!data.extensionToken) {
        await this.recordResult(event, 'NO_TOKEN');
        return;
      }
      if (data.phoneUnlinkPending) {
        await this.recordResult(event, 'UNLINK_PENDING');
        return;
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        let retry = false;
        try {
          const response = await fetch(`${API_BASE}/notify`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${data.extensionToken}`
            },
            body: JSON.stringify(event),
            signal: controller.signal
          });
          httpStatus = response.status;
          const body = await response.json().catch(() => null);

          if (response.ok && body?.success === true) {
            category = 'ACCEPTED';
            break;
          }

          if (response.status === 401 || response.status === 403) {
            category = 'AUTH_REQUIRED';
            retry = false;
            // 401 Recovery: Remove stale token locally
            try {
              await chrome.storage.local.remove(['extensionToken', 'linkedDeviceId', 'lastStatusCheck']);
              await chrome.storage.local.set({phoneConnectionState:'NOT_CONNECTED'});
            } catch { /* storage error ignored */ }

            // Notify user through desktop notification that phone linking needs restoration
            try {
              const alertKey = 'desktop:phone-auth-required';
              const stored = await chrome.storage.local.get(alertKey);
              if (!stored[alertKey] || Date.now() - Number(stored[alertKey]) > 3600000) {
                await chrome.storage.local.set({ [alertKey]: Date.now() });
                if (chrome.notifications?.create) {
                  await chrome.notifications.create('phone-auth-required', {
                    type: 'basic',
                    iconUrl: chrome.runtime.getURL('icon.png'),
                    title: 'Attendance Assistant',
                    message: 'Phone notification link expired or revoked. Please re-link in Options.',
                    priority: 2
                  });
                }
              }
            } catch { /* ignore notification failure */ }
            break;
          }

          if (response.status === 404 || response.status === 410) {
            category = 'PUSH_EXPIRED';
            retry = false;
            try {
              await chrome.storage.local.remove(['extensionToken', 'linkedDeviceId', 'lastStatusCheck']);
              await chrome.storage.local.set({phoneConnectionState:'NOT_CONNECTED'});
            } catch { /* storage error ignored */ }
            break;
          }

          if (body?.error === 'delivery_uncertain') {
            category = 'DELIVERY_UNCERTAIN';
            retry = false;
          } else if (response.status === 429) {
            category = 'RATE_LIMITED';
            const retryAfter = Number(response.headers?.get('Retry-After') || 0);
            retry = retryAfter <= 2;
          } else if (response.status >= 500) {
            category = 'SERVER_ERROR';
            retry = true;
          } else if (response.ok) {
            category = 'INVALID_RESPONSE';
            retry = false;
          } else {
            category = `FAILED_HTTP_${response.status}`;
            retry = false;
          }
        } catch (err: any) {
          if (err?.name === 'AbortError') {
            category = 'FAILED_TIMEOUT';
          } else if (err instanceof TypeError) {
            // TypeError: Failed to fetch can be CORS, host permission, DNS, or TLS.
            // Log the message (never the token) for diagnostics.
            console.warn(JSON.stringify({ event: 'push_fetch_error', category:'network_unavailable', attempt }));
            category = 'FAILED_NETWORK';
          } else {
            category = 'FAILED_NETWORK';
          }
          retry = true;
        } finally {
          clearTimeout(timer);
        }
        if (!retry || attempt === 1) break;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    } catch {
      category = 'FAILED_STORAGE';
    }
    await this.recordResult(event, category, httpStatus);
  }

  static async validateToken(force = false): Promise<{ valid: boolean; deviceId?: string; state?: 'CONNECTED'|'NOT_CONNECTED'|'ERROR' }> {
    try {
      const data = await chrome.storage.local.get(['extensionToken', 'linkedDeviceId']);
      if (!data.extensionToken) {
        return { valid: false, state:'NOT_CONNECTED' };
      }

      const storedDeviceId = typeof data.linkedDeviceId === 'string' ? data.linkedDeviceId : undefined;
      const now = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await fetch(`${API_BASE}/status`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${data.extensionToken}`
          },
          signal: controller.signal
        });



        if (response.ok) {
          const body = await response.json().catch(() => null);
          if (body?.linked === true && body.enabled !== false && typeof body.deviceId === 'string') {
            const remoteDeviceId = typeof body.deviceId === 'string' ? body.deviceId : storedDeviceId;
            if (remoteDeviceId && remoteDeviceId !== storedDeviceId) {
              await chrome.storage.local.set({ linkedDeviceId: remoteDeviceId });
            }
            await chrome.storage.local.set({lastStatusCheck:now,phoneConnectionState:'CONNECTED'});
            return { valid: true, deviceId: remoteDeviceId, state:'CONNECTED' };
          }
        }

        if (response.status === 401 || response.status === 403) {
          // Token is stale or revoked
          await chrome.storage.local.remove(['extensionToken', 'linkedDeviceId', 'lastStatusCheck']);
              await chrome.storage.local.set({phoneConnectionState:'NOT_CONNECTED'});
          const result = {
            event: 'phone_notification',
            type: 'TOKEN_VALIDATION',
            status: 'AUTH_REQUIRED',
            httpStatus: response.status,
            timestamp: now
          };
          console.log(JSON.stringify(result));
          await chrome.storage.local.set({ lastPhoneNotification: result });
          return { valid: false, state:'NOT_CONNECTED' };
        }

        // 5xx or temporary issue: do not remove token
        await chrome.storage.local.set({phoneConnectionState:'ERROR'});
        return { valid: false, deviceId: storedDeviceId, state:'ERROR' };
      } catch {
        // Network timeout / offline: retain token
        await chrome.storage.local.set({phoneConnectionState:'ERROR'});
        return { valid: false, deviceId: storedDeviceId, state:'ERROR' };
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return { valid: false, state:'NOT_CONNECTED' };
    }
  }

  private static async recordResult(event: NotificationEvent, status: string, httpStatus?: number): Promise<void> {
    const result = {
      event: 'phone_notification',
      type: event.type,
      eventId: event.eventId,
      date: event.date,
      status,
      httpStatus,
      timestamp: Date.now()
    };
    console.log(JSON.stringify(result));
    console.log(JSON.stringify({event:status==='ACCEPTED'?'PHONE_NOTIFICATION_SENT':'PHONE_NOTIFICATION_FAILED',eventId:event.eventId,status,httpStatus}));
    try {
      await chrome.storage.local.set({ lastPhoneNotification: result });
    } catch { /* never alter attendance */ }
  }
}

