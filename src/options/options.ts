const API_BASE = 'https://attendance-notifier.sushant1892004.workers.dev/api/v1';

type UIState = 'CHECKING' | 'CONNECTED' | 'NOT_CONNECTED' | 'LINKING' | 'ERROR';

document.addEventListener('DOMContentLoaded', async () => {
  const unlinkedView = document.getElementById('unlinked-view') as HTMLElement;
  const linkedView = document.getElementById('linked-view') as HTMLElement;
  const linkBtn = document.getElementById('linkBtn') as HTMLButtonElement;
  const unlinkBtn = document.getElementById('unlinkBtn') as HTMLButtonElement;
  const pairingCodeInput = document.getElementById('pairingCodeInput') as HTMLInputElement;
  const errorMessage = document.getElementById('error-message') as HTMLElement;
  const deviceIdDisplay = document.getElementById('deviceIdDisplay') as HTMLElement;
  const diagnosticBtn = document.getElementById('diagnosticBtn') as HTMLButtonElement;
  const diagnosticStatus = document.getElementById('diagnosticStatus') as HTMLElement;

  const showError = (msg: string) => {
    errorMessage.textContent = msg;
    errorMessage.style.display = 'block';
  };

  const hideError = () => {
    errorMessage.textContent = '';
    errorMessage.style.display = 'none';
  };

  const setState = (state: UIState, deviceId?: string) => {
    if (state === 'CHECKING') {
      unlinkedView.style.display = 'block';
      linkedView.style.display = 'none';
      linkBtn.disabled = true;
      linkBtn.textContent = 'Checking...';
      pairingCodeInput.disabled = false;
    } else if (state === 'CONNECTED') {
      unlinkedView.style.display = 'none';
      linkedView.style.display = 'block';
      deviceIdDisplay.textContent = deviceId || 'Linked Device';
      unlinkBtn.disabled = false;
      unlinkBtn.textContent = 'Unlink';
      linkBtn.disabled = false;
      linkBtn.textContent = 'Link Phone';
      pairingCodeInput.disabled = false;
      hideError();
    } else if (state === 'NOT_CONNECTED') {
      unlinkedView.style.display = 'block';
      linkedView.style.display = 'none';
      pairingCodeInput.value = '';
      pairingCodeInput.disabled = false;
      linkBtn.disabled = false;
      linkBtn.textContent = 'Link Phone';
    } else if (state === 'LINKING') {
      linkBtn.disabled = true;
      linkBtn.textContent = 'Linking...';
      pairingCodeInput.disabled = true;
      hideError();
    } else if (state === 'ERROR') {
      unlinkedView.style.display='block'; linkedView.style.display='none';
      linkBtn.disabled = false;
      linkBtn.textContent = 'Link Phone';
      pairingCodeInput.disabled = false;
    }
  };

  const checkServerStatus = async (token: string): Promise<{ linked: boolean; deviceId?: string; status: number }> => {
    try {
      const res = await fetch(`${API_BASE}/status`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000)
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        return { linked: data?.linked === true && data.enabled !== false && typeof data.deviceId === 'string', deviceId: typeof data?.deviceId === 'string' ? data.deviceId : undefined, status: res.status };
      }
      return { linked: false, status: res.status };
    } catch {
      return { linked: false, status: 0 };
    }
  };

  const updateView = async () => {
    setState('CHECKING');
    hideError();

    const data = await chrome.storage.local.get(['extensionToken', 'linkedDeviceId']);
    const token = typeof data.extensionToken === 'string' ? data.extensionToken : undefined;

    if (!token) {
      setState('NOT_CONNECTED');
      return;
    }

    const { linked, deviceId, status } = await checkServerStatus(token);

    if (linked) {
      if (deviceId && deviceId !== data.linkedDeviceId) {
        await chrome.storage.local.set({ linkedDeviceId: deviceId });
      }
      setState('CONNECTED', deviceId || (typeof data.linkedDeviceId==='string'?data.linkedDeviceId:undefined));
    } else if (status === 401 || status === 403) {
      // Stale / revoked / expired token! Automatically remove it.
      await chrome.storage.local.remove(['extensionToken', 'linkedDeviceId']);
      setState('NOT_CONNECTED');
    } else {
      if (status === 0) {
        showError('Unable to reach server. Please check your internet connection.');
      } else {
        showError('Server status check failed. Please try again later.');
      }
      setState('ERROR');
    }
  };

  linkBtn.addEventListener('click', async () => {
    const code = pairingCodeInput.value.trim();
    if (!/^\d{6}$/.test(code)) {
      showError('Please enter a valid 6-digit code.');
      return;
    }

    setState('LINKING');

    try {
      const res = await fetch(`${API_BASE}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: code }),
        signal: AbortSignal.timeout(10000)
      });

      const data = await res.json().catch(() => null);

      if (!res.ok) {
        throw new Error(data?.message || 'Failed to link phone.');
      }

      if (!data || !/^[a-f0-9]{64}$/.test(data.extensionToken) || typeof data.deviceId !== 'string') {
        throw new Error('Invalid server response.');
      }

      // Atomic storage write
      try {
        await chrome.storage.local.set({
          phoneUnlinkPending: false,
          extensionToken: data.extensionToken,
          linkedDeviceId: data.deviceId
        });
      } catch {
        throw new Error('Link Failed: Unable to save credentials in extension storage.');
      }

      // Authenticated Validation via /status before reporting Connected
      const validation = await checkServerStatus(data.extensionToken);
      if (!validation.linked) {
        await chrome.storage.local.remove(['extensionToken', 'linkedDeviceId']);
        throw new Error('Link Failed: Token validation failed on server.');
      }

      setState('CONNECTED', validation.deviceId || data.deviceId);

    } catch (err: any) {
      setState('ERROR');
      showError(err.message || 'Link Failed. Please try again.');
    }
  });

  unlinkBtn.addEventListener('click', async () => {
    unlinkBtn.disabled = true;
    unlinkBtn.textContent = 'Unlinking...';
    try {
      const data = await chrome.storage.local.get(['extensionToken']);
      await chrome.storage.local.set({ phoneUnlinkPending: true });

      if (typeof data.extensionToken === 'string') {
        const response = await fetch(`${API_BASE}/unlink`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${data.extensionToken}` },
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok && response.status !== 401) {
          throw new Error('Server revocation is pending. Reconnect to the internet and retry Unlink. Notifications are paused.');
        }
      }

      await chrome.storage.local.remove(['extensionToken', 'linkedDeviceId', 'phoneUnlinkPending']);
      setState('NOT_CONNECTED');
    } catch {
      unlinkBtn.disabled = false;
      unlinkBtn.textContent = 'Unlink';
      showError('Unlink could not be confirmed. Notifications are paused. Retry Unlink when online.');
    }
  });

  diagnosticBtn?.addEventListener('click', async () => {
    if (!diagnosticStatus) return;
    diagnosticStatus.textContent = 'Sending through extension notification service…';
    try {
      await chrome.runtime.sendMessage({ type: 'DIAGNOSTIC_NOTIFICATION' });
      const { lastPhoneNotification } = await chrome.storage.local.get('lastPhoneNotification') as { lastPhoneNotification?: { status: string; httpStatus?: number } };
      diagnosticStatus.textContent = `Phone notification: ${lastPhoneNotification?.status || 'No result'}${lastPhoneNotification?.httpStatus ? ' (HTTP ' + lastPhoneNotification.httpStatus + ')' : ''}`;
    } catch {
      diagnosticStatus.textContent = 'Diagnostic unavailable. Reload the extension.';
    }
  });

  // Initial render
  await updateView();
});

