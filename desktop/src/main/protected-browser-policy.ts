import { PromptScanResult } from '@leakgaurd/shared';

export const PROTECTED_AI_SITES = {
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/' },
  claude: { name: 'Claude', url: 'https://claude.ai/' },
  gemini: { name: 'Gemini', url: 'https://gemini.google.com/' },
  copilot: { name: 'Copilot', url: 'https://copilot.microsoft.com/' },
  perplexity: { name: 'Perplexity', url: 'https://www.perplexity.ai/' },
} as const;

export type ProtectedAiSite = keyof typeof PROTECTED_AI_SITES;
export type ProtectedAiMode = 'allow' | 'low' | 'block';

const protectedAiAliases: Record<ProtectedAiSite, readonly string[]> = {
  chatgpt: ['chatgpt.com', 'openai.com'],
  claude: ['claude.ai', 'anthropic.com'],
  gemini: ['gemini.google.com', 'generativelanguage.googleapis.com'],
  copilot: ['copilot.microsoft.com', 'bing.com'],
  perplexity: ['perplexity.ai'],
};

export function protectedAiSiteForHostname(hostname: string): ProtectedAiSite | null {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  for (const [site, domains] of Object.entries(protectedAiAliases) as [ProtectedAiSite, readonly string[]][]) {
    if (domains.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
      return site;
    }
  }
  return null;
}

export function applyLowRestriction(result: PromptScanResult): PromptScanResult {
  if (!result.hasRisk) return result;

  const lowRestrictionAction = result.highestRisk === 'LOW'
    ? 'allow'
    : result.highestRisk === 'MEDIUM'
      ? 'warn'
      : 'block';
  const actionPriority = { allow: 0, warn: 1, block: 2 } as const;
  const action = actionPriority[result.action] > actionPriority[lowRestrictionAction]
    ? result.action
    : lowRestrictionAction;

  return {
    ...result,
    action,
    matches: result.matches.map((match) => ({
      ...match,
      action: match.riskLevel === 'LOW'
        ? 'allow'
        : match.riskLevel === 'MEDIUM'
          ? 'warn'
          : 'block',
    })),
  };
}

export function applyProtectedAiMode(
  result: PromptScanResult,
  mode: ProtectedAiMode,
): PromptScanResult {
  if (!result.hasRisk) return result;
  if (mode === 'allow') return { ...result, action: 'allow' };
  if (mode === 'low') return applyLowRestriction(result);
  return {
    ...result,
    action: 'block',
    matches: result.matches.map((match) => ({ ...match, action: 'block' })),
  };
}

const riskOrder = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 } as const;
const allowedCategories = new Set([
  'api_key',
  'private_key',
  'password',
  'connection_string',
  'cloud_credential',
  'pii',
  'custom_keyword',
  'custom_regex',
]);

export function isProtectedAiSite(value: unknown): value is ProtectedAiSite {
  return typeof value === 'string' && Object.hasOwn(PROTECTED_AI_SITES, value);
}

export function createBlockedPromptEvent(
  result: PromptScanResult,
  hostname: string,
  timestamp = new Date().toISOString(),
) {
  if (!result.hasRisk || (result.action !== 'block' && result.action !== 'warn') || result.matches.length === 0) return null;

  const primaryMatch = result.matches[0];
  if (!allowedCategories.has(primaryMatch.category)) return null;

  return {
    targetApp: `${hostname} (LeakGaurd Managed Browser)`.slice(0, 100),
    riskLevel: result.highestRisk,
    ruleCode: primaryMatch.ruleCode.slice(0, 100),
    ruleName: primaryMatch.ruleName.slice(0, 200),
    category: primaryMatch.category,
    actionTaken: result.action === 'warn' ? ('warn' as const) : ('block' as const),
    redactedPreview: (result.redactedPrompt || '[Prompt text unavailable]').slice(0, 4000),
    explanation: primaryMatch.explanation.slice(0, 1000),
    timestamp,
  };
}

export function createPromptSubmissionEvent(
  result: PromptScanResult,
  hostname: string,
  actionTaken: 'allow' | 'warn' | 'block',
  warningResponse?: 'proceeded' | 'dismissed',
  timestamp = new Date().toISOString(),
): {
  targetApp: string;
  riskLevel: PromptScanResult['highestRisk'];
  ruleCode: string;
  ruleName: string;
  timestamp: string;
  eventType: 'prompt_submission';
  actionTaken: 'allow' | 'warn' | 'block';
  warningResponse?: 'proceeded' | 'dismissed';
  category?: string;
  redactedPreview?: string;
  explanation?: string;
} {
  const blockedEvent = actionTaken === 'allow'
    ? null
    : createBlockedPromptEvent({ ...result, action: actionTaken }, hostname, timestamp);

  return {
    ...(blockedEvent || {
      targetApp: `${hostname} (LeakGaurd Managed Browser)`.slice(0, 100),
      riskLevel: result.highestRisk,
      ruleCode: 'PROMPT_SUBMISSION',
      ruleName: 'AI submission',
      actionTaken: 'allow' as const,
      timestamp,
    }),
    eventType: 'prompt_submission' as const,
    actionTaken,
    ...(warningResponse ? { warningResponse } : {}),
  };
}

export { getOfflineProtectionState } from './offline-policy-clock';

export function isRiskAtLeast(
  risk: string,
  minimum: keyof typeof riskOrder,
): boolean {
  return Object.hasOwn(riskOrder, risk) &&
    riskOrder[risk as keyof typeof riskOrder] >= riskOrder[minimum];
}
