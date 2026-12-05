import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, Tray } from 'electron';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { spawn, spawnSync } from 'node:child_process';
import { DesktopStore } from './store';
import {
  compareAppVersions,
  getWindowsInstallerDownloadUrl,
  parseWindowsReleaseManifest,
  WindowsReleaseManifest,
} from './app-update';
import { enumerateRemovableUsbVolumes, UsbActivityEvent, UsbDlpMonitor } from './usb-dlp-monitor';
import { PromptSecurityEngine } from '../engine/scanner';
import { SecurityPolicyDTO } from '@leakgaurd/shared';
import { findManagedBrowserExecutable, isManagedBrowserKind, ManagedBrowserKind, ManagedBrowserSession } from './managed-browser';
import { prepareProtectedChromeProfile } from './chrome-profile';
import { readVerifiedExtensionFiles } from './extension-package';
import {
  hostMatchesProtectedDomain,
  isProtectedBrowserEmailAllowed,
  resolveProtectedAiDomains,
} from './ai-site-catalog';
import {
  createPromptSubmissionEvent,
  getOfflineProtectionState,
  isProtectedAiSite,
  protectedAiSiteForHostname,
  ProtectedAiMode,
  PROTECTED_AI_SITES,
} from './protected-browser-policy';
import { observeWallClock, recordPolicyValidation } from './offline-policy-clock';
import type { OfflinePolicyClockState } from './offline-policy-clock';
import { WindowsProtectionAgent } from './windows-protection';
import { EndpointEnforcementService } from './endpoint-enforcement';
import { TamperProofScheduleEvaluator } from '../engine/schedule-evaluator';

const PRODUCT_NAME = 'LeakGaurd Guard';
const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
if (app.isPackaged) {
  app.setName(PRODUCT_NAME);
  app.setPath('userData', path.join(app.getPath('appData'), PRODUCT_NAME));
} else {
  app.setName(PRODUCT_NAME);
}
const store = new DesktopStore();
const securityEngine = new PromptSecurityEngine();
const scheduleEvaluator = new TamperProofScheduleEvaluator();
const usbDlpMonitor = new UsbDlpMonitor({
  enumerateVolumes: enumerateRemovableUsbVolumes,
  onEvent: reportDesktopUsbEvent,
});
const windowsAgent = new WindowsProtectionAgent(
  securityEngine,
  (eventData) => {
    void reportDesktopEvent({ ...eventData, deviceId: store.get('deviceId') }).then((result) => {
      if (!result.success) {
        console.error('[WindowsProtection] Security event was not recorded in the admin dashboard:', result.error);
      }
    });
  },
  () => scheduleEvaluator.isProtectionActiveNow().active,
  async ({ targetName, ruleName, riskLevel }) => {
    const canAllowOnce = securityEngine.allowsEmployeeWarningBypass();
    const options = {
      type: 'warning' as const,
      title: 'LeakGaurd DLP: Sensitive content detected',
      message: `A ${riskLevel.toLowerCase()}-risk finding was detected before sending to ${targetName}.`,
      detail: `${ruleName}\n\n${canAllowOnce
        ? 'Choose whether to block this action or allow it once.'
        : 'Company policy does not allow employees to bypass this warning.'}`,
      buttons: canAllowOnce ? ['Block', 'Allow once'] : ['Block'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const response = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
    return canAllowOnce && response.response === 1;
  },
);
const endpointEnforcement = new EndpointEnforcementService(
  app.isPackaged ? app.getPath('userData') : path.resolve(__dirname, '../../.leakgaurd-dev-data'),
  { onBlocked: reportAiAccessBlocked },
);

function getBlockedAiDomains(): string[] {
  const aiSiteBlock = store.get('aiSiteBlock');
  if (aiSiteBlock) {
    return resolveProtectedAiDomains(aiSiteBlock.enabled ? aiSiteBlock.domains : []);
  }
  return resolveProtectedAiDomains(store.get('policy')?.protectedAiDomains);
}

function isAiSiteProtectionScheduleActive(): boolean {
  const policy = store.get('aiSiteBlock');
  if (policy?.enabled && policy.domains.length > 0) {
    return scheduleEvaluator.isScheduleActiveNow(policy.schedule);
  }
  return scheduleEvaluator.isProtectionActiveNow().active;
}

function getManagedBrowserBlockPolicy(): { domains: string[]; active: boolean } {
  const policy = store.get('aiSiteBlock');
  const domains = policy?.enabled ? policy.domains : [];
  const employeeAllowedInProtectedBrowser = isProtectedBrowserEmailAllowed(
    store.get('user')?.email,
    policy?.protectedBrowserAllowEmails,
  );
  return {
    domains,
    active: Boolean(
      policy?.enabled &&
      domains.length > 0 &&
      scheduleEvaluator.isScheduleActiveNow(policy.schedule) &&
      !employeeAllowedInProtectedBrowser
    ),
  };
}

function getChromeUserDataDirectory(): string {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Google', 'Chrome', 'User Data');
}

function isGoogleChromeRunning(): boolean {
  const result = spawnSync('tasklist.exe', ['/FI', 'IMAGENAME eq chrome.exe', '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    throw new Error('LeakGaurd could not check whether Chrome is open. Close Chrome and retry.');
  }
  return result.stdout.split(/\r?\n/).some((line) => /^"chrome\.exe"/i.test(line.trim()));
}

function getProtectedAiMode(site: keyof typeof PROTECTED_AI_SITES): ProtectedAiMode {
  const mode = store.get('protectedAiModes')?.[site];
  return mode === 'allow' || mode === 'block' || mode === 'low' ? mode : 'low';
}

function reportAiAccessBlocked(hostname: string): void {
  const now = Date.now();
  const recent = browserAccessEventTimes.get(hostname) || 0;
  if (now - recent < 60_000) return;
  browserAccessEventTimes.set(hostname, now);
  void reportDesktopEvent({
    eventType: 'security_detection',
    deviceId: store.get('deviceId'),
    targetApp: hostname,
    riskLevel: 'HIGH',
    ruleCode: 'AI_ACCESS_BLOCKED',
    ruleName: 'AI website access blocked',
    category: 'custom_keyword',
    actionTaken: 'block',
    explanation: 'Access to this AI website was blocked by a LeakGaurd device policy.',
  }).then((result) => {
    if (!result.success) {
      console.error('[EndpointEnforcement] AI access block was not recorded in the admin dashboard:', result.error);
    }
  });
}

// Load cached policy if available
const cachedPolicy = store.get('policy');
if (cachedPolicy) {
  securityEngine.updatePolicy(cachedPolicy);
}
endpointEnforcement.setDomains(getBlockedAiDomains());

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
const managedBrowserSessions = new Map<ManagedBrowserKind, ManagedBrowserSession>();
const protectedAiBrowserSessions = new Map<ManagedBrowserKind, ManagedBrowserSession>();
const browserEventTimes = new Map<ManagedBrowserKind, number[]>();
const browserAccessEventTimes = new Map<string, number>();
let shuttingDown = false;
let policyClockValidatedThisProcess = false;
let serverTimeSynchronizedThisProcess = false;
const productionBackendUrl = 'https://krypton-ten-theta.vercel.app/api';
const productionWebsiteUrl = 'https://krypton-ten-theta.vercel.app';
const windowsReleaseManifestUrl = `${productionWebsiteUrl}/downloads/windows-release.json`;
const extensionDownloadUrl = `${productionWebsiteUrl}/downloads/leakgaurd-browser-extension.zip`;
const extensionMetadataUrl = `${productionWebsiteUrl}/downloads/browser-extension-release.json`;
const extensionFiles = [
  'background.js',
  'content.js',
  'manifest.json',
  'pdf.worker.min.mjs',
  'protection-schedule.js',
  'popup.html',
  'popup.js',
  'tesseract-worker.min.js',
  'tesseract-core/tesseract-core.wasm.js',
  'tesseract-core/tesseract-core.wasm',
  'tesseract-core/tesseract-core-simd.wasm.js',
  'tesseract-core/tesseract-core-simd.wasm',
  'tesseract-core/tesseract-core-lstm.wasm.js',
  'tesseract-core/tesseract-core-lstm.wasm',
  'tesseract-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract-core/tesseract-core-simd-lstm.wasm',
  'tessdata/eng.traineddata.gz',
].sort();
const extensionDirectories = ['tesseract-core', 'tessdata'].sort();
const MAX_UPDATE_INSTALLER_BYTES = 250 * 1024 * 1024;
const MAX_EXTENSION_PACKAGE_BYTES = 60 * 1024 * 1024;
const MAX_EXTENSION_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;

async function fetchWindowsRelease(): Promise<WindowsReleaseManifest> {
  const response = await fetch(windowsReleaseManifestUrl, {
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Update check failed (HTTP ${response.status}).`);

  return parseWindowsReleaseManifest(await response.json());
}

function findBrowserForExtensionSetup(browser: ManagedBrowserKind): string | null {
  if (process.platform === 'win32') return findManagedBrowserExecutable(browser) || null;

  const candidates = process.platform === 'darwin'
    ? browser === 'chrome'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        ]
      : [
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          path.join(os.homedir(), 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
        ]
    : [browser === 'chrome' ? 'google-chrome' : 'microsoft-edge'];
  return candidates.find((candidate) => {
    return fsSync.existsSync(candidate);
  }) || (process.platform === 'linux' ? candidates[0] : null);
}

function openExtensionSettings(browser: ManagedBrowserKind): Promise<void> {
  const executable = findBrowserForExtensionSetup(browser);
  if (!executable) {
    throw new Error(`${browser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge'} was not found on this computer.`);
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['chrome://extensions'], {
      detached: true,
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function readLimitedResponse(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) throw new Error('The extension download was empty.');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new Error('The extension package is larger than expected.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, totalBytes);
}

const configuredBackendUrl = process.env.LEAKGAURD_API_URL || (isDev ? 'http://localhost:5000/api' : productionBackendUrl);

function getBackendUrl(): string {
  if (!configuredBackendUrl) {
    throw new Error('Production API is not configured. Set LEAKGAURD_API_URL to the deployed HTTPS API URL.');
  }

  const url = new URL(configuredBackendUrl);
  if (url.protocol !== 'https:' && !(isDev && url.protocol === 'http:')) {
    throw new Error('The desktop app requires HTTPS for API communication.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('LEAKGAURD_API_URL must not contain credentials, a query string, or a fragment.');
  }

  return url.toString().replace(/\/+$/, '');
}

function createWindow(hidden = false) {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 800,
    minHeight: 600,
    title: PRODUCT_NAME,
    show: !hidden,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    autoHideMenuBar: true,
  });

  // Restrict navigation to prevent arbitrary web redirection
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  if (process.platform === 'win32') {
    mainWindow.on('close', (event) => {
      if (tray && !shuttingDown) {
        event.preventDefault();
        mainWindow?.hide();
      }
    });
  }
}

async function createWindowsTray(): Promise<void> {
  if (process.platform !== 'win32') return;
  const icon = await app.getFileIcon(process.execPath, { size: 'small' });
  tray = new Tray(icon);
  tray.setToolTip(PRODUCT_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: 'Open LeakGaurd Guard',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) createWindow();
        else mainWindow.show();
      },
    },
    { type: 'separator' },
    { label: 'Quit LeakGaurd Guard', click: () => app.quit() },
  ]));
  tray.on('double-click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else mainWindow.show();
  });
}

function getProtectionAvailability() {
  const license = store.get('license');
  const token = store.get('token');
  const lastValidation = store.get('lastSuccessfulValidation');
  const graceHours = store.get('offlineGraceHours') || 72;
  const trustedNow = scheduleEvaluator.getAuthoritativeTime();
  const hasActiveLicense = Boolean(
    token &&
    serverTimeSynchronizedThisProcess &&
    license?.status === 'active' &&
    license.expiresAt &&
    Date.parse(license.expiresAt) > trustedNow.getTime()
  );
  const clock = store.get('policyClock');
  const graceState = getCurrentPolicyGraceState(lastValidation, graceHours, clock);
  const scheduleStatus = scheduleEvaluator.isProtectionActiveNow();
  const enforcement = endpointEnforcement.getStatus({
    licenseValid: hasActiveLicense,
    policyValid: graceState === 'valid',
    scheduleActive: scheduleStatus.active,
    platform: process.platform,
  });

  if (process.platform !== 'win32') {
    return {
      available: false,
      status: 'windows_only',
      platform: process.platform,
      browsers: [] as ManagedBrowserKind[],
      enforcement,
      scheduleStatus,
    };
  }
  if (!hasActiveLicense) {
    return {
      available: false,
      status: 'activation_required',
      platform: process.platform,
      browsers: [] as ManagedBrowserKind[],
      enforcement,
      scheduleStatus,
    };
  }
  if (graceState !== 'valid') {
    return {
      available: false,
      status: 'license_validation_required',
      platform: process.platform,
      browsers: [] as ManagedBrowserKind[],
      enforcement,
      scheduleStatus,
    };
  }

  const browsers = (['chrome', 'edge'] as const).filter((browser) =>
    Boolean(findManagedBrowserExecutable(browser))
  );
  if (browsers.length === 0) {
    return { available: false, status: 'browser_not_installed', platform: process.platform, browsers, enforcement, scheduleStatus };
  }

  return {
    available: true,
    status: enforcement.ready ? 'protected' : enforcement.state,
    platform: process.platform,
    scope: 'regular_chrome_edge_pac_plus_leakgaurd_managed_profile',
    browsers,
    enforcement,
    scheduleStatus,
  };
}

async function syncEndpointProtection() {
  if (process.platform !== 'win32') {
    windowsAgent.toggleActive(false);
    return endpointEnforcement.sync({
      shouldBlockRegularBrowsers: false,
      policyDomains: getBlockedAiDomains(),
      platform: process.platform,
    });
  }

  try {
    await endpointEnforcement.recoverStaleProxy();
  } catch (error) {
    console.error('[EndpointEnforcement] Could not recover the previous Windows proxy configuration:', error);
    windowsAgent.toggleActive(false);
    return endpointEnforcement.getStatus({
      licenseValid: false,
      policyValid: false,
      scheduleActive: false,
      platform: process.platform,
    });
  }

  const license = store.get('license');
  const hasActiveLicense = Boolean(
    store.get('token') &&
    serverTimeSynchronizedThisProcess &&
    license?.status === 'active' &&
    license.expiresAt &&
    Date.parse(license.expiresAt) > scheduleEvaluator.getAuthoritativeTime().getTime()
  );
  const policyValid = getProtectionAvailabilityPolicyValid();
  const aiSiteBlock = store.get('aiSiteBlock');
  const configuredScheduleActive = isAiSiteProtectionScheduleActive();
  const promptProtectionActive = Boolean(
    hasActiveLicense &&
    policyValid &&
    serverTimeSynchronizedThisProcess &&
    configuredScheduleActive
  );
  windowsAgent.toggleActive(promptProtectionActive);
  const shouldBlockRegularBrowsers = Boolean(
    hasActiveLicense &&
    policyValid &&
    serverTimeSynchronizedThisProcess &&
    configuredScheduleActive
  );
  const shouldBlockAiApplications = Boolean(
    hasActiveLicense &&
    policyValid &&
    serverTimeSynchronizedThisProcess &&
    aiSiteBlock?.enabled &&
    aiSiteBlock.domains.length > 0 &&
    scheduleEvaluator.isScheduleActiveNow(aiSiteBlock.schedule)
  );
  windowsAgent.setAiApplicationsBlocked(shouldBlockAiApplications);
  const status = await endpointEnforcement.sync({
    shouldBlockRegularBrowsers,
    policyDomains: getBlockedAiDomains(),
    platform: process.platform,
  });

  if (!promptProtectionActive) {
    await closeManagedBrowserSessions();
  }
  return status;
}

function getProtectionAvailabilityPolicyValid(): boolean {
  return getCurrentPolicyGraceState(
    store.get('lastSuccessfulValidation'),
    store.get('offlineGraceHours') || 72,
    store.get('policyClock'),
  ) === 'valid';
}

function getCurrentPolicyGraceState(
  lastValidation: string | undefined,
  graceHours: number,
  clock: OfflinePolicyClockState | undefined,
) {
  const now = Date.now();
  const observedClock = observeWallClock(clock || null, now);
  if (clock && observedClock && observedClock.maxObservedWallMs !== clock.maxObservedWallMs) {
    store.set('policyClock', observedClock);
  }
  return getOfflineProtectionState(
    lastValidation,
    graceHours,
    now,
    observedClock,
    Math.floor(process.uptime() * 1000),
    policyClockValidatedThisProcess,
  );
}

async function openProtectedBrowser(siteValue: unknown) {
  if (process.platform !== 'win32') {
    return { success: false, error: 'Managed Chrome/Edge protection is currently available on Windows only.' };
  }
  if (!isProtectedAiSite(siteValue)) {
    return { success: false, error: 'Choose a supported AI website.' };
  }

  const heartbeat = await performBackgroundHeartbeat();
  if (!heartbeat.valid) {
    return { success: false, error: 'LeakGaurd could not validate this license. Reconnect and try again.' };
  }

  const availability = getProtectionAvailability();
  if (!availability.available) {
    return { success: false, error: 'Activate a valid license and reconnect to LeakGaurd before using protected browsing.' };
  }
  if (availability.enforcement?.failClosed && availability.enforcement.state === 'policy_expired') {
    return { success: false, error: 'Cached policy is no longer valid. This device is Not Protected until it revalidates.' };
  }
  if (!isAiSiteProtectionScheduleActive()) {
    return { success: false, error: 'Protected browsing is only required during administrator-configured hours. Regular Chrome/Edge are not blocked right now.' };
  }
  const requestedHostname = new URL(PROTECTED_AI_SITES[siteValue].url).hostname;
  const blockPolicy = getManagedBrowserBlockPolicy();
  if (blockPolicy.active && hostMatchesProtectedDomain(requestedHostname, blockPolicy.domains)) {
    return {
      success: false,
      error: 'Company policy blocks this AI site in the protected browser for this employee. Ask your admin to allow your LeakGaurd sign-in email.',
    };
  }

  const userEmail = store.get('user')?.email;
  const approvedChromeEmail = isProtectedBrowserEmailAllowed(
    userEmail,
    store.get('aiSiteBlock')?.protectedBrowserAllowEmails,
  ) && typeof userEmail === 'string'
    ? userEmail.trim().toLowerCase()
    : null;
  const browserValue: ManagedBrowserKind = approvedChromeEmail
    ? 'chrome'
    : protectedAiBrowserSessions.keys().next().value ||
      (findManagedBrowserExecutable('chrome') ? 'chrome' : 'edge');
  if (!findManagedBrowserExecutable(browserValue)) {
    return { success: false, error: 'Install Google Chrome or Microsoft Edge to use protected AI.' };
  }

  const profileRoot = approvedChromeEmail
    ? path.join(
        app.getPath('userData'),
        'protected-ai-browser-profiles',
        crypto.createHash('sha256').update(approvedChromeEmail).digest('hex'),
      )
    : path.join(app.getPath('userData'), 'protected-ai-browser-profiles');
  let browserSession = protectedAiBrowserSessions.get(browserValue);
  try {
    if (!browserSession) {
      let profileDirectory: string | undefined;
      if (approvedChromeEmail) {
        const protectedProfile = await prepareProtectedChromeProfile(
          getChromeUserDataDirectory(),
          path.join(profileRoot, browserValue),
          approvedChromeEmail,
          isGoogleChromeRunning,
        );
        profileDirectory = protectedProfile.profileDirectory;
      }
      browserSession = await ManagedBrowserSession.launch({
        browser: browserValue,
        profileRoot,
        profileDirectory,
        scanner: securityEngine,
        getSiteMode: (hostname) => protectedAiSiteForHostname(hostname) ? 'low' : 'allow',
        getDeviceBlockPolicy: getManagedBrowserBlockPolicy,
        onAccessBlocked: reportAiAccessBlocked,
        onSubmission: (result, hostname, actionTaken, warningResponse) =>
          reportBrowserSubmission(browserValue, result, hostname, actionTaken, warningResponse),
      });
      protectedAiBrowserSessions.set(browserValue, browserSession);
    }

    await browserSession.openUrl(PROTECTED_AI_SITES[siteValue].url);
    return { success: true };
  } catch (error) {
    protectedAiBrowserSessions.delete(browserValue);
    await browserSession?.close();
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not connect LeakGaurd to the selected browser.',
    };
  }
}

app.whenReady().then(() => {
  setupIpcHandlers();
  if (process.platform === 'win32' && app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  }
  void createWindowsTray()
    .catch((error) => {
      console.error('[WindowsTray] Could not create the background tray icon:', error);
    })
    .then(() => createWindow(process.platform === 'win32' && app.commandLine.hasSwitch('hidden') && tray !== null));

  if (store.get('token')) {
    void performBackgroundHeartbeat().then(async () => {
      await syncEndpointProtection();
      await resumeUsbMonitoringIfConsented();
    });
  }
  setInterval(() => {
    void performBackgroundHeartbeat().then(async () => {
      await syncEndpointProtection();
      await resumeUsbMonitoringIfConsented();
    });
  }, 60 * 1000);
  setInterval(() => {
    void syncEndpointProtection();
  }, 30 * 1000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else mainWindow?.show();
    });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (shuttingDown) return;
  event.preventDefault();
  shuttingDown = true;
  tray?.destroy();
  tray = null;
  windowsAgent.stopAllMonitors();
  void Promise.all([
    closeManagedBrowserSessions(),
    usbDlpMonitor.stop(),
    endpointEnforcement.stop(),
  ]).finally(() => app.quit());
});

function setupIpcHandlers() {
  // Device info
  ipcMain.handle('desktop:get-device-info', () => {
    return {
      deviceId: store.get('deviceId'),
      deviceName: store.get('deviceName') || os.hostname(),
      platform: process.platform,
      osVersion: `${os.type()} ${os.release()}`,
      appVersion: app.getVersion(),
    };
  });

  ipcMain.handle('desktop:download-browser-extension', async (_, browserValue: unknown) => {
    if (!isManagedBrowserKind(browserValue)) {
      return { success: false, error: 'Choose Chrome or Edge.' };
    }
    try {
      const metadataResponse = await fetch(extensionMetadataUrl, { redirect: 'error' });
      if (!metadataResponse.ok) {
        return { success: false, error: 'Could not verify the available extension package.' };
      }
      const metadata = await metadataResponse.json() as { available?: boolean; sha256Checksum?: string };
      if (
        metadata.available !== true ||
        typeof metadata.sha256Checksum !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(metadata.sha256Checksum)
      ) {
        return { success: false, error: 'No verified browser extension package is currently available.' };
      }

      const response = await fetch(extensionDownloadUrl, { redirect: 'error' });
      if (!response.ok) {
        return { success: false, error: `Extension download failed (HTTP ${response.status}).` };
      }

      const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (contentType && contentType !== 'application/zip' && contentType !== 'application/octet-stream') {
        return { success: false, error: 'The extension download was not a valid ZIP package.' };
      }

      const packageBytes = await readLimitedResponse(response, MAX_EXTENSION_PACKAGE_BYTES);
      if (
        packageBytes.length < 4 ||
        packageBytes[0] !== 0x50 ||
        packageBytes[1] !== 0x4b ||
        packageBytes[2] !== 0x03 ||
        packageBytes[3] !== 0x04
      ) {
        return { success: false, error: 'The downloaded extension package is invalid.' };
      }
      const checksum = crypto.createHash('sha256').update(packageBytes).digest('hex');
      if (checksum !== metadata.sha256Checksum.toLowerCase()) {
        return { success: false, error: 'The extension package did not pass its integrity check.' };
      }

      const extensionRoot = path.join(app.getPath('userData'), 'browser-extension');
      const browserDirectory = path.join(extensionRoot, browserValue);
      const stagingDirectory = path.join(extensionRoot, `${browserValue}-${crypto.randomUUID()}`);
      let installedDirectory = false;
      try {
        await fs.mkdir(extensionRoot, { recursive: true });
        const extractedFiles = readVerifiedExtensionFiles(
          packageBytes,
          extensionFiles,
          extensionDirectories,
          MAX_EXTENSION_UNCOMPRESSED_BYTES,
        );
        await fs.mkdir(stagingDirectory, { recursive: true });
        for (const relativePath of extensionFiles) {
          const contents = extractedFiles[relativePath];
          if (!contents) throw new Error('The extension ZIP is missing a required file.');
          const filePath = path.join(stagingDirectory, ...relativePath.split('/'));
          await fs.mkdir(path.dirname(filePath), { recursive: true });
          await fs.writeFile(filePath, contents, { flag: 'wx' });
        }
        const manifest = JSON.parse(Buffer.from(extractedFiles['manifest.json']).toString('utf8')) as {
          manifest_version?: number;
          background?: { service_worker?: string };
          content_scripts?: Array<{ js?: string[] }>;
        };
        if (
          manifest.manifest_version !== 3 ||
          manifest.background?.service_worker !== 'background.js' ||
          !manifest.content_scripts?.some((script) => script.js?.includes('content.js'))
        ) {
          throw new Error('The downloaded extension manifest is invalid.');
        }

        await fs.rm(browserDirectory, { recursive: true, force: true });
        await fs.rename(stagingDirectory, browserDirectory);
        installedDirectory = true;
        if (process.platform === 'win32') {
          const existingSession = managedBrowserSessions.get(browserValue);
          if (existingSession) {
            await existingSession.close();
            managedBrowserSessions.delete(browserValue);
          }
          const session = await ManagedBrowserSession.launch({
            browser: browserValue,
            profileRoot: path.join(app.getPath('userData'), 'protected-browser-profiles'),
            extensionDirectory: browserDirectory,
            scanner: securityEngine,
            getSiteMode: (hostname) => {
              const protectedSite = protectedAiSiteForHostname(hostname);
              return protectedSite ? getProtectedAiMode(protectedSite) : 'allow';
            },
            getDeviceBlockPolicy: getManagedBrowserBlockPolicy,
            onAccessBlocked: reportAiAccessBlocked,
            onSubmission: (result, hostname, actionTaken, warningResponse) =>
              reportBrowserSubmission(browserValue, result, hostname, actionTaken, warningResponse),
          });
          managedBrowserSessions.set(browserValue, session);
        } else {
          await openExtensionSettings(browserValue);
        }
      } catch (error) {
        await fs.rm(stagingDirectory, { recursive: true, force: true });
        if (installedDirectory) {
          return {
            success: true,
            extensionDirectory: browserDirectory,
            loadedInManagedProfile: false,
            browserSettingsError: error instanceof Error ? error.message : 'Could not open browser extensions settings.',
          };
        }
        throw error;
      }

      return {
        success: true,
        extensionDirectory: browserDirectory,
        loadedInManagedProfile: process.platform === 'win32',
      };
    } catch (error) {
      console.error('[ExtensionDownload] Could not download browser extension:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Could not download the browser extension.',
      };
    }
  });

  ipcMain.handle('desktop:create-extension-pairing', async (_, browser: unknown) => {
    if (browser !== 'chrome' && browser !== 'edge') {
      return { success: false, error: 'Choose Chrome or Edge.' };
    }
    const token = store.get('token');
    const deviceId = store.get('deviceId');
    if (!token || !deviceId) return { success: false, error: 'Sign in to LeakGaurd Desktop first.' };
    try {
      const response = await fetch(`${getBackendUrl()}/desktop/extension/pair`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ deviceId, browser }),
      });
      const data = (await response.json()) as { pairingCode?: string; expiresAt?: string; error?: string };
      if (!response.ok) return { success: false, error: data.error || 'Could not create an activation code.' };
      return { success: true, pairingCode: data.pairingCode, expiresAt: data.expiresAt };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Could not connect to LeakGaurd.',
      };
    }
  });

  ipcMain.handle('desktop:get-extension-status', async () => {
    const token = store.get('token');
    const deviceId = store.get('deviceId');
    if (!token || !deviceId) return { status: 'not_installed', installed: false, connected: false, protectionActive: false };
    try {
      const response = await fetch(
        `${getBackendUrl()}/desktop/extension/status?deviceId=${encodeURIComponent(deviceId)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await response.json() as Record<string, unknown>;
      if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Could not load extension status.');
      return data;
    } catch (error) {
      return {
        status: 'unavailable',
        installed: false,
        connected: false,
        protectionActive: false,
        error: error instanceof Error ? error.message : 'Could not connect to LeakGaurd.',
      };
    }
  });

  ipcMain.handle('desktop:copy-text', (_event, value: unknown) => {
    if (typeof value !== 'string' || value.length > 1000) return { success: false };
    clipboard.writeText(value);
    return { success: true };
  });

  // Stored state
  ipcMain.handle('desktop:get-stored-state', () => {
    return store.getAll();
  });

  ipcMain.handle('desktop:get-website-protection-availability', () => getProtectionAvailability());
  ipcMain.handle('desktop:get-windows-protection-summary', () => {
    const summary = windowsAgent.getSummary();
    const availability = getProtectionAvailability();
    const enforcement = availability.enforcement;
    const active = Boolean(enforcement?.ready || summary.inputMonitorReady || summary.aiApplicationsBlocked);
    return {
      ...summary,
      platform: process.platform,
      protectedAiModes: Object.fromEntries(
        Object.keys(PROTECTED_AI_SITES).map((site) => [
          site,
          getProtectedAiMode(site as keyof typeof PROTECTED_AI_SITES),
        ]),
      ),
      active,
      noExtensionRequired: true,
      stats: {
        scannedCount: summary.stats.scannedCount,
        blockedCount: summary.stats.blockedCount,
        allowedCount: summary.stats.allowedCount,
      },
      scheduleStatus: availability.scheduleStatus,
      scheduleConfig: scheduleEvaluator.getConfig(),
      enforcement,
      protectionLabel: active ? 'Protected' : 'Not Protected',
    };
  });
  ipcMain.handle('desktop:toggle-windows-protection', async () => {
    const schedule = scheduleEvaluator.isProtectionActiveNow();
    await syncEndpointProtection();
    return {
      success: false,
      active: schedule.active && getProtectionAvailability().enforcement?.ready === true,
      error: 'A local pause control cannot override the administrator schedule. Protection follows company policy.',
    };
  });
  ipcMain.handle('desktop:toggle-windows-target', (_event, targetId: unknown, enabled: unknown) => {
    if (typeof targetId === 'string' && typeof enabled === 'boolean') {
      windowsAgent.setTargetEnabled(targetId, enabled);
    }
    return { success: true };
  });
  ipcMain.handle('desktop:inspect-text', (_event, text: unknown) => {
    if (typeof text !== 'string') return { blocked: false };
    return windowsAgent.inspectClipboard(text);
  });
  ipcMain.handle('desktop:inspect-typed-prompt', (_event, text: unknown, target: unknown) => {
    if (typeof text !== 'string') return { blocked: false };
    return windowsAgent.inspectTypedPrompt(text, typeof target === 'string' ? target : 'ChatGPT');
  });
  ipcMain.handle('desktop:get-usb-monitor-status', () => usbDlpMonitor.getStatus());
  ipcMain.handle('desktop:set-usb-monitoring', async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return { success: false, error: 'Monitoring choice must be enabled or disabled.' };
    return setUsbMonitoringEnabled(enabled);
  });
  ipcMain.handle('desktop:open-protected-browser', (_event, site: unknown) =>
    openProtectedBrowser(site)
  );
  ipcMain.handle('desktop:set-protected-ai-mode', (_event, siteValue: unknown, mode: unknown) => {
    if (!isProtectedAiSite(siteValue) || (mode !== 'allow' && mode !== 'low' && mode !== 'block')) {
      return { success: false, error: 'Choose a supported AI website and protection mode.' };
    }
    const modes = store.get('protectedAiModes') || {};
    store.set('protectedAiModes', { ...modes, [siteValue]: mode });
    return { success: true, protectedAiModes: store.get('protectedAiModes') };
  });

  // Version
  ipcMain.handle('desktop:get-version', () => app.getVersion());
  ipcMain.handle('desktop:check-for-updates', async () => {
    const currentVersion = app.getVersion();
    if (process.platform !== 'win32' || !app.isPackaged) {
      return { supported: false, currentVersion, updateAvailable: false };
    }

    const release = await fetchWindowsRelease();
    const versionComparison = compareAppVersions(currentVersion, release.version);
    if (versionComparison < 0) {
      throw new Error('Published update information is older than this installed version. Try again after the release manifest is refreshed.');
    }
    return {
      supported: true,
      currentVersion,
      latestVersion: release.version,
      updateAvailable: versionComparison > 0,
      signatureStatus: release.signatureStatus,
    };
  });
  ipcMain.handle('desktop:install-update', async () => {
    if (process.platform !== 'win32' || !app.isPackaged) {
      return { success: false, error: 'In-app updates are currently available for the installed Windows app only.' };
    }

    const currentVersion = app.getVersion();
    const release = await fetchWindowsRelease();
    if (compareAppVersions(currentVersion, release.version) >= 0) {
      return { success: false, error: 'LeakGaurd is already up to date.' };
    }

    const unsignedWarning = release.signatureStatus === 'unsigned'
      ? '\n\nThis installer is not code-signed. Windows may show its normal publisher warning. LeakGaurd will not bypass or disable Windows security.'
      : '';
    const confirmation = await dialog.showMessageBox({
      type: 'info',
      title: 'Update LeakGaurd',
      message: `Install LeakGaurd ${release.version}?`,
      detail: `The update will be downloaded and verified, then LeakGaurd will close and the setup wizard will update the existing installation. Your sign-in and settings are kept.${unsignedWarning}`,
      buttons: ['Update now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (confirmation.response !== 0) return { success: false, cancelled: true };

    const installerUrl = new URL(release.installerDownloadUrl);
    if (installerUrl.href !== getWindowsInstallerDownloadUrl(release.version)) {
      throw new Error('The update download location is invalid.');
    }

    const response = await fetch(installerUrl, {
      cache: 'no-store',
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!response.ok || !response.body) {
      throw new Error(`Could not download the update (HTTP ${response.status}).`);
    }
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > MAX_UPDATE_INSTALLER_BYTES) {
      await response.body.cancel();
      throw new Error('The update installer is larger than expected.');
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    const checksum = crypto.createHash('sha256');
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_UPDATE_INSTALLER_BYTES) {
          await reader.cancel();
          throw new Error('The update installer is larger than expected.');
        }
        const chunk = Buffer.from(value);
        chunks.push(chunk);
        checksum.update(chunk);
      }
    } finally {
      reader.releaseLock();
    }

    if (
      totalBytes === 0 ||
      checksum.digest('hex').toLowerCase() !== release.installerSha256Checksum.toLowerCase()
    ) {
      throw new Error('The downloaded update failed its integrity check. Nothing was installed.');
    }

    const installerPath = path.join(os.tmpdir(), `LeakGaurd-Security-Setup-${release.version}-${process.pid}.exe`);
    await fs.writeFile(installerPath, Buffer.concat(chunks, totalBytes));
    const installer = spawn(installerPath, [], { detached: true, stdio: 'ignore', windowsHide: false });
    await new Promise<void>((resolve, reject) => {
      installer.once('error', reject);
      installer.once('spawn', resolve);
    });
    installer.unref();
    app.quit();
    return { success: true };
  });

  // External link
  ipcMain.handle('desktop:open-external', (_, url: string) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
  });

  // Prompt scanning (local engine evaluation)
  ipcMain.handle('desktop:scan-prompt', (_, prompt: string) => {
    const graceState = getCurrentPolicyGraceState(
      store.get('lastSuccessfulValidation'),
      store.get('offlineGraceHours') || 72,
      store.get('policyClock'),
    );
    if (graceState !== 'valid') {
      return {
        hasRisk: true,
        highestRisk: 'CRITICAL',
        action: 'block',
        matches: [],
        redactedPrompt: '[redacted]',
        explanation: `Offline grace period (${store.get('offlineGraceHours') || 72} hours) has expired without server contact. Prompt submission is locked until license re-validation.`,
      };
    }

    return securityEngine.scan(prompt);
  });

  // Activation with backend
  ipcMain.handle('desktop:activate', async (_, { licenseKey, email, password }) => {
    try {
      const payload = {
        licenseKey: licenseKey.trim().toUpperCase(),
        email: email.trim().toLowerCase(),
        password,
        deviceId: store.get('deviceId'),
        deviceName: store.get('deviceName') || os.hostname(),
        platform: process.platform,
        osVersion: `${os.type()} ${os.release()}`,
        appVersion: app.getVersion(),
      };

      const res = await fetch(`${getBackendUrl()}/desktop/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as any;
      if (!res.ok) {
        return { success: false, error: data.error || 'Activation failed' };
      }

      // Store credentials & policy
      store.set('licenseKey', licenseKey);
      store.set('token', data.token);
      store.set('refreshToken', data.refreshToken);
      store.set('user', data.user);
      store.set('license', data.license);
      store.set('policy', data.policy);
      if (data.license?.offlineGraceHours) {
        store.set('offlineGraceHours', data.license.offlineGraceHours);
      }

      if (data.serverTime) {
        scheduleEvaluator.syncServerTime(data.serverTime);
        const clock = recordPolicyValidation(data.serverTime, Math.floor(process.uptime() * 1000));
        if (clock) {
          store.set('policyClock', clock);
          store.set('lastSuccessfulValidation', data.serverTime);
          policyClockValidatedThisProcess = true;
          serverTimeSynchronizedThisProcess = true;
        }
      }
      if (data.ownership || data.schedule) {
        scheduleEvaluator.updateConfig(data.ownership, data.schedule);
      }
      if (Object.prototype.hasOwnProperty.call(data, 'aiSiteBlock')) {
        const previousBlockPolicy = store.get('aiSiteBlock');
        store.set('aiSiteBlock', data.aiSiteBlock || undefined);
        endpointEnforcement.setDomains(getBlockedAiDomains());
        if (JSON.stringify(previousBlockPolicy) !== JSON.stringify(data.aiSiteBlock || undefined)) {
          await Promise.all(
            [...managedBrowserSessions.values(), ...protectedAiBrowserSessions.values()]
              .map((session) => session.refreshDeviceBlockPolicy()),
          );
        }
      }

      if (data.policy) {
        securityEngine.updatePolicy(data.policy);
        windowsAgent.updateScanner(securityEngine);
        endpointEnforcement.setDomains(getBlockedAiDomains());
      }
      await syncEndpointProtection();

      return { success: true, ...data };
    } catch (err: any) {
      return { success: false, error: `Could not reach server: ${err.message}` };
    }
  });

  // Heartbeat check-in
  ipcMain.handle('desktop:heartbeat', async () => {
    return performBackgroundHeartbeat();
  });

  // Report security incident to backend
  ipcMain.handle('desktop:report-event', async (_, eventData) => {
    return reportDesktopEvent({
      ...eventData,
      deviceId: store.get('deviceId'),
    });
  });

  // Logout
  ipcMain.handle('desktop:logout', async (_event, licenseKey: unknown) => {
    const storedLicenseKey = store.get('licenseKey');
    if (
      typeof licenseKey !== 'string' ||
      typeof storedLicenseKey !== 'string' ||
      licenseKey.trim().toUpperCase() !== storedLicenseKey.trim().toUpperCase()
    ) {
      return { success: false, error: 'The license key does not match. This device was not deactivated.' };
    }

    windowsAgent.toggleActive(false);
    await endpointEnforcement.stop();
    const token = store.get('token');
    const deviceId = store.get('deviceId');
    await usbDlpMonitor.stop();
    store.set('usbMonitoringEnabled', false);
    let usbConsentRevoked = !token || !deviceId;
    if (token && deviceId) {
      try {
        const response = await fetch(`${getBackendUrl()}/desktop/usb-monitoring`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ deviceId, enabled: false }),
        });
        usbConsentRevoked = response.ok;
      } catch (error) {
        console.warn('[USBMonitoring] Could not revoke server consent during logout:', error);
      }
    }
    let extensionRevoked = !token || !deviceId;
    if (token && deviceId) {
      try {
        const response = await fetch(`${getBackendUrl()}/desktop/extension/session`, {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ deviceId }),
        });
        extensionRevoked = response.ok;
      } catch (error) {
        console.warn('[ExtensionSession] Could not revoke extension session during logout:', error);
      }
    }
    store.clearAuth();
    policyClockValidatedThisProcess = false;
    serverTimeSynchronizedThisProcess = false;
    await closeManagedBrowserSessions();
    return {
      success: true,
      warning: [
        extensionRevoked ? null : 'Browser protection remains registered; a company administrator can revoke it from the Devices dashboard.',
        usbConsentRevoked ? null : 'USB monitoring stopped on this computer, but server consent could not be updated while offline.',
      ].filter(Boolean).join(' ') || undefined,
    };
  });
}

async function setUsbMonitoringEnabled(enabled: boolean) {
  const token = store.get('token');
  const deviceId = store.get('deviceId');
  if (!token || !deviceId) return { success: false, error: 'Activate LeakGaurd before changing USB monitoring.' };

  if (!enabled) {
    await usbDlpMonitor.stop();
    store.set('usbMonitoringEnabled', false);
    try {
      const response = await fetch(`${getBackendUrl()}/desktop/usb-monitoring`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ deviceId, enabled: false }),
      });
      if (!response.ok) {
        const data = await response.json() as { error?: string };
        return { success: false, status: usbDlpMonitor.getStatus(), error: data.error || 'Monitoring stopped locally, but server consent could not be updated.' };
      }
      return { success: true, status: usbDlpMonitor.getStatus() };
    } catch (error) {
      return {
        success: false,
        status: usbDlpMonitor.getStatus(),
        error: `Monitoring stopped locally, but server consent could not be updated: ${error instanceof Error ? error.message : 'network error'}`,
      };
    }
  }

  if (process.platform !== 'win32') {
    return { success: false, error: 'USB storage monitoring is currently supported on Windows only.' };
  }
  const heartbeat = await performBackgroundHeartbeat();
  if (!heartbeat.valid || heartbeat.offline) {
    return { success: false, error: 'Connect to LeakGaurd and validate an active license before enabling USB monitoring.' };
  }

  try {
    const consentResponse = await fetch(`${getBackendUrl()}/desktop/usb-monitoring`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceId, enabled: true }),
    });
    const consentData = await consentResponse.json() as { error?: string };
    if (!consentResponse.ok) throw new Error(consentData.error || 'The server did not accept monitoring consent.');
    store.set('usbMonitoringEnabled', true);
    const status = await usbDlpMonitor.setEnabled(true);
    if (status.error) throw new Error(status.error);
    return { success: true, status };
  } catch (error) {
    await usbDlpMonitor.stop();
    store.set('usbMonitoringEnabled', false);
    try {
      await fetch(`${getBackendUrl()}/desktop/usb-monitoring`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ deviceId, enabled: false }),
      });
    } catch (revokeError) {
      console.error('[USBMonitoring] Could not revoke consent after monitor startup failed:', revokeError);
    }
    return { success: false, error: error instanceof Error ? error.message : 'Could not start USB monitoring.' };
  }
}

async function resumeUsbMonitoringIfConsented(heartbeat?: { valid: boolean; offline?: boolean }): Promise<void> {
  if (!store.get('usbMonitoringEnabled') || process.platform !== 'win32') return;
  if (usbDlpMonitor.getStatus().enabled) return;
  const validation = heartbeat || await performBackgroundHeartbeat();
  if (!validation.valid || validation.offline) {
    console.warn('[USBMonitoring] Monitoring remains off until the device can validate online.');
    if (store.get('usbMonitoringEnabled')) {
      usbDlpMonitor.setUnavailable('Monitoring is paused until LeakGaurd can validate online; USB events are not queued while offline.');
    }
    return;
  }
  try {
    const status = await usbDlpMonitor.setEnabled(true);
    if (status.error) console.error('[USBMonitoring] Could not resume monitoring:', status.error);
  } catch (error) {
    console.error('[USBMonitoring] Could not resume monitoring:', error);
  }
}

async function reportDesktopUsbEvent(event: UsbActivityEvent): Promise<void> {
  const token = store.get('token');
  const deviceId = store.get('deviceId');
  if (!token || !deviceId || !store.get('usbMonitoringEnabled')) {
    throw new Error('USB activity was not uploaded because the authenticated monitoring session is unavailable.');
  }
  const response = await fetch(`${getBackendUrl()}/desktop/usb-events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...event, deviceId }),
  });
  if (!response.ok) {
    const result = await response.json() as { error?: string };
    throw new Error(result.error || `USB activity upload failed with status ${response.status}.`);
  }
}

function reportBrowserSubmission(
  browser: ManagedBrowserKind,
  result: import('@leakgaurd/shared').PromptScanResult,
  hostname: string,
  actionTaken: 'allow' | 'warn' | 'block',
  warningResponse?: 'proceeded' | 'dismissed',
): void {
  const now = Date.now();
  const recent = (browserEventTimes.get(browser) || [])
    .filter((timestamp) => now - timestamp < 60 * 1000);
  if (recent.length >= 60) return;
  recent.push(now);
  browserEventTimes.set(browser, recent);

  const report = createPromptSubmissionEvent(
    result,
    hostname,
    actionTaken,
    warningResponse,
  );
  if (report) {
    void reportDesktopEvent({
      ...report,
      redactedPreview: store.get('policy')?.redactedPromptLoggingEnabled === true ? report.redactedPreview : undefined,
      deviceId: store.get('deviceId'),
    });
  }
}

async function closeManagedBrowserSessions(): Promise<void> {
  const sessions = [...managedBrowserSessions.values(), ...protectedAiBrowserSessions.values()];
  managedBrowserSessions.clear();
  protectedAiBrowserSessions.clear();
  await Promise.all(sessions.map(async (session) => {
    try {
      await session.close();
    } catch (error) {
      console.warn('[ProtectedBrowser] Could not close managed browser cleanly:', error);
    }
  }));
}

async function reportDesktopEvent(eventData: Record<string, unknown>) {
    try {
      const token = store.get('token');
      if (!token) return { success: false, error: 'Unauthenticated' };

      const res = await fetch(`${getBackendUrl()}/desktop/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(eventData),
      });

      if (!res.ok) {
        const err = (await res.json()) as any;
        return { success: false, error: err.error };
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
}

async function performBackgroundHeartbeat() {
  const token = store.get('token');
  const deviceId = store.get('deviceId');
  if (!token || !deviceId) return { valid: false, error: 'Not activated' };

  try {
    const res = await fetch(`${getBackendUrl()}/desktop/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        deviceId,
        appVersion: app.getVersion(),
      }),
    });

    const data = (await res.json()) as any;
    if (res.ok && data.valid) {
      if (data.serverTime) {
        scheduleEvaluator.syncServerTime(data.serverTime);
        const clock = recordPolicyValidation(data.serverTime, Math.floor(process.uptime() * 1000));
        if (clock) {
          store.set('policyClock', clock);
          store.set('lastSuccessfulValidation', data.serverTime);
          policyClockValidatedThisProcess = true;
          serverTimeSynchronizedThisProcess = true;
        }
      }
      if (data.ownership || data.schedule) {
        scheduleEvaluator.updateConfig(data.ownership, data.schedule);
      }
      if (Object.prototype.hasOwnProperty.call(data, 'aiSiteBlock')) {
        const previousBlockPolicy = store.get('aiSiteBlock');
        store.set('aiSiteBlock', data.aiSiteBlock || undefined);
        endpointEnforcement.setDomains(getBlockedAiDomains());
        if (JSON.stringify(previousBlockPolicy) !== JSON.stringify(data.aiSiteBlock || undefined)) {
          await Promise.all(
            [...managedBrowserSessions.values(), ...protectedAiBrowserSessions.values()]
              .map((session) => session.refreshDeviceBlockPolicy()),
          );
        }
      }
      if (data.policy) {
        store.set('policy', data.policy);
        securityEngine.updatePolicy(data.policy);
        windowsAgent.updateScanner(securityEngine);
        endpointEnforcement.setDomains(getBlockedAiDomains());
        if (data.policy.offlineGracePeriodHours) {
          store.set('offlineGraceHours', data.policy.offlineGracePeriodHours);
        }
      }
      if (data.license) {
        store.set('license', { ...store.get('license'), ...data.license });
      }
      if (data.offlineGraceHours) {
        store.set('offlineGraceHours', data.offlineGraceHours);
      }
      await syncEndpointProtection();
      return { valid: true, ...data };
    } else {
      console.warn('[DesktopHeartbeat] Heartbeat validation failed:', data);
      store.set('license', { ...store.get('license'), status: data.status || 'inactive' });
      await closeManagedBrowserSessions();
      await usbDlpMonitor.stop();
      store.set('usbMonitoringEnabled', false);
      await syncEndpointProtection();
      return { valid: false, error: data.message || 'Validation failed' };
    }
  } catch (err: any) {
    console.warn('[DesktopHeartbeat] Heartbeat network check failed, entering offline grace window:', err.message);
    const protectionAvailable = getProtectionAvailability().available;
    if (!protectionAvailable) await closeManagedBrowserSessions();
    await syncEndpointProtection();
    if (usbDlpMonitor.getStatus().enabled) {
      await usbDlpMonitor.stop();
      usbDlpMonitor.setUnavailable('Monitoring is paused because the API is unreachable; USB events are not queued while offline.');
    }
    return { valid: protectionAvailable, offline: true, error: err.message };
  }
}
