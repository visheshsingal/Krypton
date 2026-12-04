# LeakGaurd Browser Extension

This is one shared Manifest V3 extension package. It does not contain customer credentials or a customer-specific license. On both Windows and macOS, the browser popup accepts the company license key; the browser is registered under the company's active administrator account and consumes that admin's device allowance. Activation requires only the company license key—no employee email, password, or one-time code. The extension session lasts 30 days.

Users cannot disconnect/revoke a registered extension from the LeakGaurd popup or by signing out of LeakGaurd Desktop. A company administrator can disable it from the Company Admin **Devices** dashboard and can later allow registration again there; the browser user must activate it again. Chrome/Edge still allow the local user to disable or uninstall an extension unless the organization manages the browser with enterprise policies; LeakGaurd does not bypass those browser controls.

## Build the common ZIP

From the repository root, run:

```sh
npm --prefix desktop install
npm run extension:build
```

The install is a one-time step if desktop dependencies are not already installed.
The script bundles the desktop `PromptSecurityEngine` and built-in rules into `public/downloads/leakgaurd-browser-extension.zip`. The archive contains only the extension files and can be distributed unchanged to all customers.

License-key activation on both platforms is associated with the company administrator, not an individual employee, because the key alone cannot identify an employee. The browser is registered as a device under that administrator and counts against the existing per-user device limit; it does not create a separate seat.

In LeakGaurd Desktop on Windows, choose Chrome or Edge and click **Install extension in LeakGaurd browser**. LeakGaurd downloads and verifies the common ZIP, extracts it into the current user's application-data folder, and starts its separate LeakGaurd-managed browser profile with the extension loaded. It does not change or install into the user's ordinary Chrome/Edge profiles. If that managed browser is already open, LeakGaurd restarts it to load the prepared extension.

The desktop app's **Open protected AI** buttons use a separate isolated Chrome/Edge profile and inspect AI prompt network requests locally with the desktop scanner; this text-prompt protection does not require the extension. It automatically chooses Chrome when installed, otherwise Edge. Its default severity behavior blocks HIGH/CRITICAL, warns on MEDIUM, and allows LOW. This extension-free path does not scan file uploads; use the browser extension for file scanning.

## Development or managed installation

1. For a Windows test, use **Install extension in LeakGaurd browser** in Desktop; no Developer mode or folder selection is needed in that isolated profile.
2. To test in an ordinary Chrome/Edge profile, install the common ZIP using **Load unpacked** (Developer mode and the browser's one-time approval are required).
3. On either Windows or macOS, open the extension popup and enter the company license key.

The isolated Windows test profile uses Chrome/Edge's command-line extension loading option and does not automate or alter the user's ordinary profile. Installing an unpacked extension in an ordinary profile still requires Developer mode and a one-time manual folder selection; a desktop app cannot silently approve it. This is not a consumer-friendly Chrome Web Store installation. A license key is a bearer credential: anyone who obtains it may attempt to register a browser under the company administrator until the key is rotated or the administrator revokes the license/browser.

### Local Mac testing

From the repository root, run `npm --prefix desktop run build:extension:local`. This creates an unpacked development build in `desktop/extension/.local-build` that only connects to `http://localhost:3000`; it does not change the customer ZIP or its release metadata. Start the local Next.js app with `npm run dev`, then in Chrome or Edge open the extensions page, enable Developer mode, choose **Load unpacked**, and select that folder. Activate the extension popup using a test company license key. The local API still requires a working local `.env`/database configuration. Remove the local extension from the browser when finished.

## Detection and privacy boundaries

- Built-in severity levels classify exposed passwords, database/application keys, API tokens, private keys, and credential-bearing connection strings as high or critical risk and block them by default. Labeled personal details such as emails are medium risk and warn before submission; company policy controls high-risk blocking and medium-risk warnings. Prompt text is evaluated locally.
- The extension injects only on the supported ChatGPT, Claude, Gemini, Copilot/Bing, and Perplexity host patterns in `manifest.json`.
- Prompt text is scanned locally using the same engine and company policy as the desktop scanner. By default, the extension sends only the hostname and bounded event metadata for blocked submissions; it does not send prompt text or excerpts.
- On those supported sites, selected or dropped PDF, DOCX, XLSX, PPTX, common text/CSV, and supported image files are scanned locally before the extension resumes the upload event. Documents use local text extraction and English OCR; no file bytes, extracted text, or filenames are sent to LeakGaurd. Activity records may include the file count and normalized file extensions only. Legacy binary XLS files are not supported and are stopped rather than uploaded unscanned.
- File scanning is capped at 15 MB per file, 10 files per selection, 30 PDF pages, and bounded image/archive processing. Unsupported, encrypted, corrupt, oversized, empty, or otherwise unreadable files are stopped instead of being allowed through unscanned. Scanned PDFs/documents with image content are OCR-checked. This is limited to browser file selection/drop events on the listed AI-site pages; site UI changes, synthetic-event handling, browser-native routes, other browsers, and content submitted outside those page interfaces can limit or prevent coverage. The extension-free desktop protected browser scans text prompts but does not inspect file uploads.
- A company administrator can explicitly enable **Log redacted AI prompt previews** in the dashboard. When enabled, the extension records allowed and blocked submission attempts with a preview redacted by built-in and company-defined rules locally and rechecked server-side. This may still include confidential text that does not match a configured rule; the setting is off by default and should be enabled only with appropriate employee notice and company approval.
- Submission interception is best-effort on supported page forms, send buttons, and Enter-to-submit. Websites can change their UI, and this cannot protect unsupported pages, browser-native routes, other browsers, or content submitted through non-page interfaces.
- The extension requires Chrome/Edge permission to run on the listed AI-site domains and access to the LeakGaurd API. It does not use native messaging or a browser extension companion host.
- Server heartbeats run every five minutes. License, subscription, user-seat, or device revocation disables protection on the next successful heartbeat. During a network outage, the last policy may remain active for the account's configured offline grace period; remote revocation cannot be learned while offline.
- The extension runs as a user-level browser client. It is not tamper-proof against a local administrator or a user who deliberately modifies/removes the extension.

## Store publication requirements

Chrome Web Store publishing still requires a publisher account, review, final permissions/privacy disclosures, and the assigned store listing ID. Edge Add-ons publication is a separate manual submission. No store listing, approval, or managed-install deployment is created by this repository.
