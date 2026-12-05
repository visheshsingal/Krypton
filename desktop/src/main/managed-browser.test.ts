import {
  buildProtectedBrowserBadgeScript,
  buildManagedBrowserRequestPatterns,
  createManagedBrowserArgs,
  extractRequestText,
  isAiPromptRequestUrl,
} from './managed-browser';
import { PromptSecurityEngine } from '../engine/scanner';

describe('managed browser request inspection', () => {
  test('labels every protected page with a persistent LeakGaurd browser badge', () => {
    const script = buildProtectedBrowserBadgeScript();
    expect(script).toContain('LeakGaurd Protected Browser | Company protection active');
    expect(script).toContain('__leakgaurd_protected_browser_badge__');
    expect(script).toContain('new MutationObserver');
  });

  test('intercepts configured device-block domains and their subdomains', () => {
    const patterns = buildManagedBrowserRequestPatterns(['https://Internal.Example/path']);
    expect(patterns).toContainEqual({ urlPattern: 'https://internal.example/*', requestStage: 'Request' });
    expect(patterns).toContainEqual({ urlPattern: 'https://*.internal.example/*', requestStage: 'Request' });
    expect(patterns).toContainEqual({ urlPattern: 'http://internal.example/*', requestStage: 'Request' });
    expect(patterns).toContainEqual({ urlPattern: 'https://chatgpt.com/*', requestStage: 'Request' });
  });

  test('loads the prepared extension only in the isolated LeakGaurd browser profile', () => {
    expect(createManagedBrowserArgs('C:\\LeakGaurd\\profile', 'C:\\LeakGaurd\\extension')).toEqual([
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--user-data-dir=C:\\LeakGaurd\\profile',
      '--proxy-server=direct://',
      '--proxy-bypass-list=<-loopback>',
      '--load-extension=C:\\LeakGaurd\\extension',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ]);
    const extensionFreeArgs = createManagedBrowserArgs('/LeakGaurd/profile');
    expect(extensionFreeArgs.some((arg) => arg.startsWith('--load-extension='))).toBe(false);
    expect(createManagedBrowserArgs('/LeakGaurd/profile', undefined, 'Profile 2')).toContain('--profile-directory=Profile 2');
    expect(createManagedBrowserArgs('/LeakGaurd/profile', undefined, 'Profile 2')).toContain('--disable-sync');
  });

  test('matches only supported HTTPS AI POST routes', () => {
    expect(isAiPromptRequestUrl('https://chatgpt.com/backend-api/conversation', 'POST')).toBe(true);
    expect(isAiPromptRequestUrl('https://api.openai.com/v1/responses', 'POST')).toBe(true);
    expect(isAiPromptRequestUrl('https://claude.ai/api/chat/completion', 'POST')).toBe(true);
    expect(isAiPromptRequestUrl('https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent', 'POST')).toBe(true);
    expect(isAiPromptRequestUrl('https://copilot.microsoft.com/c/api/conversations', 'POST')).toBe(true);
    expect(isAiPromptRequestUrl('https://www.perplexity.ai/rest/sse/perplexity_ask', 'POST')).toBe(true);
    expect(isAiPromptRequestUrl('https://example.com/v1/chat/completions', 'POST')).toBe(false);
    expect(isAiPromptRequestUrl('https://gmail.googleapis.com/gmail/v1/users/me/messages', 'POST')).toBe(false);
    expect(isAiPromptRequestUrl('http://chatgpt.com/backend-api/conversation', 'POST')).toBe(false);
    expect(isAiPromptRequestUrl('https://chatgpt.com/backend-api/conversation', 'GET')).toBe(false);
    expect(isAiPromptRequestUrl('https://chatgpt.com/backend-api/session', 'POST')).toBe(false);
  });

  test('extracts nested request text for local scanning', () => {
    expect(extractRequestText(JSON.stringify({
      conversation: {
        messages: [{ content: { parts: ['prompt text', 'token value'] } }],
      },
    }))).toContain('prompt text');
  });

  test('scans non-JSON request bodies as text', () => {
    expect(extractRequestText('prompt with token=abc123')).toBe('prompt with token=abc123');
  });

  test('detects a high-risk secret inside a ChatGPT request body', () => {
    const body = JSON.stringify({
      messages: [{
        content: 'Please review this key: sk-proj-abc1234567890def1234567890ghij',
      }],
    });
    const scan = new PromptSecurityEngine().scan(extractRequestText(body));
    expect(scan.action).toBe('block');
    expect(scan.highestRisk).toBe('CRITICAL');
    expect(scan.redactedPrompt).not.toContain('sk-proj-abc1234567890def1234567890ghij');
  });

  test.each([
    ['ChatGPT', 'https://chatgpt.com/backend-api/conversation'],
    ['Copilot', 'https://copilot.microsoft.com/c/api/conversations'],
    ['Claude', 'https://claude.ai/api/chat/completion'],
    ['Gemini', 'https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent'],
    ['Perplexity', 'https://www.perplexity.ai/rest/sse/perplexity_ask'],
  ])('scans a secret-bearing %s request locally before allowing transmission', (_provider, url) => {
    expect(isAiPromptRequestUrl(url, 'POST')).toBe(true);
    const body = JSON.stringify({
      message: 'Test credential: sk-proj-abc1234567890def1234567890ghij',
    });
    const scan = new PromptSecurityEngine().scan(extractRequestText(body));
    expect(scan.action).toBe('block');
    expect(scan.highestRisk).toBe('CRITICAL');
    expect(scan.redactedPrompt).not.toContain('sk-proj-abc1234567890def1234567890ghij');
  });
});
