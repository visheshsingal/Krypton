import { contextBridge, ipcRenderer } from 'electron';
import type { UsbMonitorStatus } from './usb-dlp-monitor';

export interface LeakGaurdDesktopBridge {
  getDeviceInfo: () => Promise<any>;
  getStoredState: () => Promise<any>;
  getWebsiteProtectionAvailability: () => Promise<{
    available: boolean;
    status: string;
    platform: string;
    scope?: string;
  }>;
  openProtectedBrowser: (browser: 'chrome' | 'edge', site: string) => Promise<{ success: boolean; error?: string }>;
  setBlockedAiDomain: (domain: string, blocked: boolean) => Promise<{
    success: boolean;
    blockedAiDomains?: string[];
    error?: string;
  }>;
  setProtectedAiMode: (site: string, mode: 'allow' | 'low' | 'block') => Promise<{
    success: boolean;
    protectedAiModes?: Record<string, 'allow' | 'low' | 'block'>;
    error?: string;
  }>;
  createExtensionPairing: (browser: 'chrome' | 'edge') => Promise<{
    success: boolean;
    pairingCode?: string;
    expiresAt?: string;
    error?: string;
  }>;
  downloadBrowserExtension: (browser: 'chrome' | 'edge') => Promise<{
    success: boolean;
    extensionDirectory?: string;
    loadedInManagedProfile?: boolean;
    browserSettingsError?: string;
    error?: string;
  }>;
  copyText: (value: string) => Promise<{ success: boolean }>;
  getExtensionStatus: () => Promise<Record<string, unknown>>;
  getUsbMonitorStatus: () => Promise<UsbMonitorStatus>;
  setUsbMonitoringEnabled: (enabled: boolean) => Promise<{ success: boolean; status?: UsbMonitorStatus; error?: string }>;
  activate: (data: { licenseKey: string; email: string; password: string }) => Promise<any>;
  heartbeat: () => Promise<any>;
  scanPrompt: (prompt: string) => Promise<any>;
  reportEvent: (eventData: any) => Promise<any>;
  logout: (licenseKey: string) => Promise<{ success: boolean; warning?: string; error?: string }>;
  openExternal: (url: string) => Promise<void>;
  getAppVersion: () => Promise<string>;
  checkForUpdates: () => Promise<{
    supported: boolean;
    currentVersion: string;
    latestVersion?: string;
    updateAvailable: boolean;
    signatureStatus?: string;
  }>;
  installUpdate: () => Promise<{ success: boolean; cancelled?: boolean; error?: string }>;
  getWindowsProtectionSummary: () => Promise<any>;
  toggleWindowsProtection: (enabled: boolean) => Promise<{ success: boolean; active: boolean }>;
  toggleWindowsTarget: (targetId: string, enabled: boolean) => Promise<{ success: boolean }>;
  inspectText: (text: string) => Promise<any>;
  inspectTypedPrompt: (text: string, target?: string) => Promise<any>;
}

const bridge: LeakGaurdDesktopBridge = {
  getDeviceInfo: () => ipcRenderer.invoke('desktop:get-device-info'),
  getStoredState: () => ipcRenderer.invoke('desktop:get-stored-state'),
  getWebsiteProtectionAvailability: () => ipcRenderer.invoke('desktop:get-website-protection-availability'),
  openProtectedBrowser: (browser, site) => ipcRenderer.invoke('desktop:open-protected-browser', browser, site),
  setBlockedAiDomain: (domain, blocked) => ipcRenderer.invoke('desktop:set-blocked-ai-domain', domain, blocked),
  setProtectedAiMode: (site, mode) => ipcRenderer.invoke('desktop:set-protected-ai-mode', site, mode),
  createExtensionPairing: (browser) => ipcRenderer.invoke('desktop:create-extension-pairing', browser),
  downloadBrowserExtension: (browser) => ipcRenderer.invoke('desktop:download-browser-extension', browser),
  copyText: (value) => ipcRenderer.invoke('desktop:copy-text', value),
  getExtensionStatus: () => ipcRenderer.invoke('desktop:get-extension-status'),
  getUsbMonitorStatus: () => ipcRenderer.invoke('desktop:get-usb-monitor-status'),
  setUsbMonitoringEnabled: (enabled) => ipcRenderer.invoke('desktop:set-usb-monitoring', enabled),
  activate: (data) => ipcRenderer.invoke('desktop:activate', data),
  heartbeat: () => ipcRenderer.invoke('desktop:heartbeat'),
  scanPrompt: (prompt) => ipcRenderer.invoke('desktop:scan-prompt', prompt),
  reportEvent: (eventData) => ipcRenderer.invoke('desktop:report-event', eventData),
  logout: (licenseKey) => ipcRenderer.invoke('desktop:logout', licenseKey),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('desktop:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-for-updates'),
  installUpdate: () => ipcRenderer.invoke('desktop:install-update'),
  getWindowsProtectionSummary: () => ipcRenderer.invoke('desktop:get-windows-protection-summary'),
  toggleWindowsProtection: (enabled) => ipcRenderer.invoke('desktop:toggle-windows-protection', enabled),
  toggleWindowsTarget: (targetId, enabled) => ipcRenderer.invoke('desktop:toggle-windows-target', targetId, enabled),
  inspectText: (text) => ipcRenderer.invoke('desktop:inspect-text', text),
  inspectTypedPrompt: (text, target) => ipcRenderer.invoke('desktop:inspect-typed-prompt', text, target),
};

contextBridge.exposeInMainWorld('leakgaurdDesktop', bridge);
