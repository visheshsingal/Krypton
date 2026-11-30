import React, { FormEvent, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  Globe,
  LockKeyhole,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';

type SiteId = 'chatgpt' | 'claude' | 'gemini' | 'copilot' | 'perplexity';
type SiteMode = 'allow' | 'low' | 'block';
type BrowserKind = 'chrome' | 'edge';

const AI_SITES: Array<{ id: SiteId; name: string; url: string }> = [
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai/' },
  { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/' },
  { id: 'copilot', name: 'Copilot', url: 'https://copilot.microsoft.com/' },
  { id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/' },
];

interface StoredState {
  token?: string;
  user?: { name?: string; email?: string };
  license?: { expiresAt?: string; status?: string };
  licenseKey?: string;
  protectedAiModes?: Partial<Record<SiteId, SiteMode>>;
}

interface ActivityEvent {
  id: string;
  timestamp: string;
  targetName: string;
  actionTaken: 'block' | 'warn' | 'allow';
  riskLevel: string;
  ruleName: string;
}

interface ProtectionSummary {
  active: boolean;
  platform: string;
  blockedAiDomains?: string[];
  protectedAiModes?: Partial<Record<SiteId, SiteMode>>;
  stats?: { scannedCount?: number; blockedCount?: number; allowedCount?: number };
  recentEvents?: ActivityEvent[];
}

const bridge = (window as any).leakgaurdDesktop;

export default function App() {
  const [storedState, setStoredState] = useState<StoredState | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [isActivated, setIsActivated] = useState(false);
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [blockedDomains, setBlockedDomains] = useState<string[]>([]);
  const [domainInput, setDomainInput] = useState('');
  const [domainError, setDomainError] = useState<string | null>(null);
  const [domainSaving, setDomainSaving] = useState(false);
  const [siteModes, setSiteModes] = useState<Partial<Record<SiteId, SiteMode>>>({});
  const [selectedBrowser, setSelectedBrowser] = useState<BrowserKind>('chrome');
  const [openingSite, setOpeningSite] = useState<SiteId | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ProtectionSummary | null>(null);
  const [appVersion, setAppVersion] = useState('');
  const [deactivating, setDeactivating] = useState(false);
  const [showDeactivationDialog, setShowDeactivationDialog] = useState(false);
  const [deactivationKey, setDeactivationKey] = useState('');
  const [deactivationError, setDeactivationError] = useState<string | null>(null);

  const refreshSummary = async () => {
    if (!bridge?.getWindowsProtectionSummary) return;
    try {
      const current: ProtectionSummary = await bridge.getWindowsProtectionSummary();
      if (!current) return;
      setSummary(current);
      if (Array.isArray(current.blockedAiDomains)) setBlockedDomains(current.blockedAiDomains);
      if (current.protectedAiModes) setSiteModes(current.protectedAiModes);
    } catch (error) {
      console.warn('Could not refresh protection status:', error);
    }
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!bridge) return;
        const [state, version] = await Promise.all([
          bridge.getStoredState().catch(() => null),
          bridge.getAppVersion().catch(() => ''),
        ]);
        if (!active) return;
        setAppVersion(version);
        if (state) {
          setStoredState(state);
          setIsActivated(Boolean(state.token));
          setSiteModes(state.protectedAiModes || {});
        }
        if (state?.token) await refreshSummary();
      } catch (error) {
        console.warn('Could not initialize LeakGaurd:', error);
      } finally {
        if (active) setIsInitializing(false);
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isActivated) return;
    const timer = window.setInterval(() => void refreshSummary(), 10_000);
    return () => window.clearInterval(timer);
  }, [isActivated]);

  const handleLogin = async (event: FormEvent) => {
    event.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      if (!bridge?.activate) throw new Error('Desktop sign-in is unavailable in this app build.');
      const result = await bridge.activate({
        licenseKey: licenseKeyInput,
        email: emailInput,
        password: passwordInput,
      });
      if (!result?.success) {
        setAuthError(result?.error || 'Activation failed. Check your company credentials and license.');
        return;
      }
      const state = await bridge.getStoredState();
      setStoredState(state);
      setIsActivated(true);
      setSiteModes(state?.protectedAiModes || {});
      await refreshSummary();
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Could not connect to LeakGaurd.');
    } finally {
      setAuthLoading(false);
    }
  };

  const addBlockedDomain = async (event: FormEvent) => {
    event.preventDefault();
    if (!domainInput.trim()) return;
    setDomainSaving(true);
    setDomainError(null);
    try {
      const result = await bridge.setBlockedAiDomain(domainInput, true);
      if (!result?.success) {
        setDomainError(result?.error || 'Could not add that website.');
        return;
      }
      setBlockedDomains(result.blockedAiDomains || []);
      setDomainInput('');
    } catch (error) {
      setDomainError(error instanceof Error ? error.message : 'Could not update the AI block list.');
    } finally {
      setDomainSaving(false);
    }
  };

  const removeBlockedDomain = async (domain: string) => {
    setDomainSaving(true);
    setDomainError(null);
    try {
      const result = await bridge.setBlockedAiDomain(domain, false);
      if (!result?.success) {
        setDomainError(result?.error || `Could not unblock ${domain}.`);
        return;
      }
      setBlockedDomains(result.blockedAiDomains || []);
    } catch (error) {
      setDomainError(error instanceof Error ? error.message : `Could not unblock ${domain}.`);
    } finally {
      setDomainSaving(false);
    }
  };

  const changeSiteMode = async (site: SiteId, mode: SiteMode) => {
    setActionError(null);
    try {
      const result = await bridge.setProtectedAiMode(site, mode);
      if (!result?.success) {
        setActionError(result?.error || 'Could not save this AI setting.');
        return;
      }
      setSiteModes(result.protectedAiModes || {});
      setStoredState((state) => state ? { ...state, protectedAiModes: result.protectedAiModes } : state);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not save this AI setting.');
    }
  };

  const openProtectedSite = async (site: SiteId) => {
    setOpeningSite(site);
    setActionError(null);
    try {
      const result = await bridge.openProtectedBrowser(selectedBrowser, site);
      if (!result?.success) setActionError(result?.error || 'Could not open the protected AI browser.');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not open the protected AI browser.');
    } finally {
      setOpeningSite(null);
    }
  };

  const deactivate = () => {
    setDeactivationKey('');
    setDeactivationError(null);
    setShowDeactivationDialog(true);
  };

  const confirmDeactivation = async (event: FormEvent) => {
    event.preventDefault();
    setDeactivating(true);
    try {
      const result = await bridge.logout(deactivationKey);
      if (!result?.success) {
        setDeactivationError(result?.error || 'The device could not be deactivated.');
        return;
      }
      setShowDeactivationDialog(false);
      setIsActivated(false);
      setStoredState(null);
      setSummary(null);
    } catch (error) {
      setDeactivationError(error instanceof Error ? error.message : 'The device could not be deactivated.');
    } finally {
      setDeactivating(false);
    }
  };

  if (isInitializing) {
    return <LoadingScreen />;
  }

  if (!isActivated) {
    return (
      <div className="min-h-screen bg-slate-50 px-5 py-10 text-slate-950">
        <main className="mx-auto grid min-h-[calc(100vh-5rem)] max-w-5xl items-center gap-12 md:grid-cols-[1fr_420px]">
          <section>
            <Brand />
            <p className="mt-12 text-sm font-semibold text-blue-700">AI access and prompt protection</p>
            <h1 className="mt-3 max-w-lg text-4xl font-semibold tracking-tight sm:text-5xl">One simple place to manage AI use.</h1>
            <p className="mt-5 max-w-lg text-base leading-7 text-slate-600">
              Block AI websites in regular Chrome or Edge, or open a protected AI workspace with your company rules.
            </p>
          </section>
          <form onSubmit={handleLogin} className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
            <h2 className="text-xl font-semibold">Connect this device</h2>
            <p className="mt-1 text-sm text-slate-500">Use the license and employee account from your company.</p>
            {authError && <ErrorBanner message={authError} />}
            <label className="mt-6 block text-sm font-medium" htmlFor="license-key">License key</label>
            <input id="license-key" required value={licenseKeyInput} onChange={(event) => setLicenseKeyInput(event.target.value)} placeholder="KRYP-XXXX-XXXX-XXXX-XXXX" className={inputClass} />
            <label className="mt-4 block text-sm font-medium" htmlFor="email">Work email</label>
            <input id="email" required type="email" autoComplete="username" value={emailInput} onChange={(event) => setEmailInput(event.target.value)} placeholder="you@company.com" className={inputClass} />
            <label className="mt-4 block text-sm font-medium" htmlFor="password">Password</label>
            <input id="password" required type="password" autoComplete="current-password" value={passwordInput} onChange={(event) => setPasswordInput(event.target.value)} placeholder="Your password" className={inputClass} />
            <button disabled={authLoading} className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60">
              {authLoading && <RefreshCw className="h-4 w-4 animate-spin" />}
              {authLoading ? 'Connecting…' : 'Connect device'}
            </button>
            <p className="mt-4 text-xs leading-5 text-slate-500">License, account, company membership and device capacity are checked during activation.</p>
          </form>
        </main>
      </div>
    );
  }

  const ready = summary?.active === true;
  const stats = summary?.stats || {};
  const recentEvents = summary?.recentEvents || [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-950">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <Brand />
          <div className="flex items-center gap-4">
            <span className="hidden text-sm text-slate-600 sm:inline">{storedState?.user?.email}</span>
            <button type="button" onClick={deactivate} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              <LogOut className="h-4 w-4" /> Deactivate
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-8 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-blue-700">Device control</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">AI protection</h1>
            <p className="mt-2 text-sm text-slate-600">Choose what gets blocked and how protected AI tools behave.</p>
          </div>
          <div className={`inline-flex items-center gap-2 rounded-full border px-3 py-2 text-sm font-semibold ${ready ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
            <span className={`h-2 w-2 rounded-full ${ready ? 'bg-emerald-600' : 'bg-amber-500'}`} />
            {ready ? 'Protection active' : 'Protection needs attention'}
          </div>
        </div>

        {actionError && <ErrorBanner message={actionError} />}

        <section className="mt-7 grid gap-5 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7">
            <SectionHeading icon={<LockKeyhole className="h-5 w-5" />} title="1. Block AI websites" subtitle="These websites are blocked in regular Chrome and Edge on this device." />
            <form onSubmit={addBlockedDomain} className="mt-6 flex gap-2">
              <input aria-label="AI website domain" value={domainInput} onChange={(event) => setDomainInput(event.target.value)} placeholder="Type a domain, e.g. example.ai" className={`${inputClass} mt-0 min-w-0 flex-1`} />
              <button type="submit" disabled={domainSaving || !domainInput.trim()} className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
                {domainSaving ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add
              </button>
            </form>
            {domainError && <p className="mt-3 text-sm text-red-700" role="alert">{domainError}</p>}
            <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
              {blockedDomains.length === 0 ? (
                <p className="p-4 text-sm text-slate-500">No AI websites are currently blocked.</p>
              ) : blockedDomains.map((domain) => (
                <div key={domain} className="flex items-center justify-between gap-3 px-4 py-3">
                  <span className="flex min-w-0 items-center gap-2 truncate text-sm font-medium"><Globe className="h-4 w-4 shrink-0 text-slate-400" />{domain}</span>
                  <button type="button" onClick={() => void removeBlockedDomain(domain)} disabled={domainSaving} aria-label={`Unblock ${domain}`} className="rounded-md p-2 text-slate-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-50">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs leading-5 text-slate-500">Browser blocking uses Windows user-level proxy settings. Other browsers, VPNs, or changed proxy settings can bypass it.</p>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7">
            <SectionHeading icon={<ShieldCheck className="h-5 w-5" />} title="2. Open protected AI" subtitle="Choose the AI, its access mode, and which browser LeakGaurd opens." />
            <div className="mt-5 flex gap-2" role="group" aria-label="Choose browser">
              {(['chrome', 'edge'] as const).map((browser) => (
                <button key={browser} type="button" onClick={() => setSelectedBrowser(browser)} className={`rounded-lg border px-3 py-2 text-sm font-medium capitalize ${selectedBrowser === browser ? 'border-blue-700 bg-blue-50 text-blue-800' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                  {browser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge'}
                </button>
              ))}
            </div>
            <div className="mt-4 space-y-3">
              {AI_SITES.map((site) => {
                const mode = siteModes[site.id] || 'low';
                return (
                  <div key={site.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
                    <div className="min-w-[100px]">
                      <p className="text-sm font-semibold">{site.name}</p>
                      <p className="mt-0.5 text-xs text-slate-500">{mode === 'block' ? 'Blocked in protected browser' : mode === 'low' ? 'Low-risk prompt rules' : 'Company prompt rules'}</p>
                    </div>
                    <select aria-label={`${site.name} protection mode`} value={mode} onChange={(event) => void changeSiteMode(site.id, event.target.value as SiteMode)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                      <option value="allow">Allow</option>
                      <option value="low">Low</option>
                      <option value="block">Block</option>
                    </select>
                    <button type="button" onClick={() => void openProtectedSite(site.id)} disabled={openingSite !== null || mode === 'block' || summary?.platform !== 'win32'} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300">
                      {openingSite === site.id ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />}
                      Open
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="mt-4 text-xs leading-5 text-slate-500">Low: LOW is allowed, MEDIUM asks before sending, HIGH/CRITICAL are blocked. Company policy can disable the MEDIUM allow-once option. Allow mode still follows company prompt rules.</p>
            {summary?.platform !== 'win32' && <p className="mt-3 text-sm text-amber-700">Protected Chrome/Edge is currently available on Windows only.</p>}
          </section>
        </section>

        <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-blue-50 p-2 text-blue-700"><Activity className="h-5 w-5" /></div>
            <div>
              <h2 className="text-lg font-semibold">Activity</h2>
              <p className="text-sm text-slate-500">Recent events are also sent to your company admin dashboard.</p>
            </div>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <Stat label="Prompts inspected" value={stats.scannedCount} />
            <Stat label="Blocked" value={stats.blockedCount} />
            <Stat label="Allowed" value={stats.allowedCount} />
          </div>
          <div className="mt-5 divide-y divide-slate-100 border-t border-slate-100">
            {recentEvents.slice(0, 5).map((event) => (
              <div key={event.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{event.ruleName}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{event.targetName} · {new Date(event.timestamp).toLocaleString()}</p>
                </div>
                <span className={`text-xs font-bold uppercase ${event.actionTaken === 'block' ? 'text-red-700' : event.actionTaken === 'warn' ? 'text-amber-700' : 'text-emerald-700'}`}>{event.actionTaken}</span>
              </div>
            ))}
            {recentEvents.length === 0 && <p className="py-4 text-sm text-slate-500">No recent protection events.</p>}
          </div>
        </section>

        <footer className="mt-5 flex flex-wrap justify-between gap-2 text-xs text-slate-500">
          <span>LeakGaurd · {storedState?.license?.expiresAt ? `License expires ${new Date(storedState.license.expiresAt).toLocaleDateString()}` : 'Device protection'}</span>
          <span>Version {appVersion || '—'}</span>
        </footer>
      </main>
      {showDeactivationDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
          <form onSubmit={confirmDeactivation} role="dialog" aria-modal="true" aria-labelledby="deactivation-title" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <h2 id="deactivation-title" className="text-lg font-semibold">Deactivate this device?</h2>
            <p className="mt-2 text-sm leading-5 text-slate-600">Enter the license key to stop protection and sign out.</p>
            {deactivationError && <ErrorBanner message={deactivationError} />}
            <input autoFocus required value={deactivationKey} onChange={(event) => setDeactivationKey(event.target.value)} aria-label="License key" placeholder="KRYP-XXXX-XXXX-XXXX-XXXX" className={`${inputClass} mt-5`} />
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setShowDeactivationDialog(false)} disabled={deactivating} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={deactivating} className="inline-flex items-center gap-2 rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
                {deactivating && <RefreshCw className="h-4 w-4 animate-spin" />}
                Deactivate
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

const inputClass = 'mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none transition placeholder:text-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100';

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-700 text-white"><ShieldCheck className="h-5 w-5" /></div>
      <span className="text-sm font-bold tracking-tight">LeakGaurd</span>
    </div>
  );
}

function SectionHeading({ icon, title, subtitle }: { icon: React.ReactNode; title: string; subtitle: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="rounded-lg bg-blue-50 p-2 text-blue-700">{icon}</div>
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-1 text-sm leading-5 text-slate-500">{subtitle}</p>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value?: number }) {
  return (
    <div className="rounded-xl bg-slate-50 p-4">
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{(value || 0).toLocaleString()}</p>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 text-slate-600">
      <RefreshCw className="h-5 w-5 animate-spin text-blue-700" />
      <span className="ml-3 text-sm font-medium">Starting LeakGaurd…</span>
    </div>
  );
}
