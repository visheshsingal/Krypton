const form = document.getElementById('license-form');
const input = document.getElementById('license-key');
const button = document.getElementById('activate-button');
const status = document.getElementById('protection-status');

function showState(state) {
  status.className = state.authorized ? 'active' : '';
  if (state.authorized) {
    status.textContent = `Protection active${state.status === 'offline' ? ' (offline grace)' : ''}.`;
    form.hidden = true;
  } else if (state.status === 'license_invalid' || state.status === 'revoked') {
    status.textContent = 'License invalid or browser disabled. Check your license key or contact your company administrator.';
    form.hidden = false;
  } else {
    status.textContent = 'Enter your company license key to register this browser.';
    form.hidden = false;
  }
}

chrome.runtime.sendMessage({ type: 'REFRESH_STATUS' }, showState);

form.addEventListener('submit', (event) => {
  event.preventDefault();
  button.disabled = true;
  status.className = '';
  status.textContent = 'Checking company license…';
  chrome.runtime.sendMessage(
    {
      type: 'ACTIVATE_BROWSER_ONLY',
      licenseKey: input.value.trim(),
    },
    (result) => {
      button.disabled = false;
      if (chrome.runtime.lastError || !result?.success) {
        status.className = 'error';
        status.textContent = result?.error || chrome.runtime.lastError?.message || 'Activation failed.';
        return;
      }
      input.value = '';
      showState({ authorized: true, status: 'protection_active' });
    },
  );
});
