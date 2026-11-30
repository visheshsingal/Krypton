# LeadGaurd Browser Extension

This is one shared Manifest V3 extension package. It does not contain customer credentials or a customer-specific license. On Windows, activation continues to use a single-use, ten-minute code issued by LeadGaurd Desktop. On macOS, the browser popup accepts only the company license key; the browser is registered under the company's active administrator account and consumes that admin's device allowance. No employee email or password is requested. Both flows issue a 30-day extension session.

Users cannot disconnect/revoke a registered extension from the LeadGaurd popup or by signing out of LeadGaurd Desktop. A company administrator can disable it from the Company Admin **Devices** dashboard and can later allow registration again there; the browser user must activate it again. Chrome/Edge still allow the local user to disable or uninstall an extension unless the organization manages the browser with enterprise policies; LeadGaurd does not bypass those browser controls.

## Build the common ZIP

From the repository root, run:

```sh
npm --prefix desktop install
npm run extension:build
```

The install is a one-time step if desktop dependencies are not already installed.
The script bundles the desktop `PromptSecurityEngine` and built-in rules into `public/downloads/leadgaurd-browser-extension.zip`. The archive contains only the extension files and can be distributed unchanged to all customers.

Windows pairing is bound to the employee and registered desktop device that generated the code. macOS license-key activation is associated with the company administrator, not an individual employee, because the key alone cannot identify an employee. The browser is registered as a device under that administrator and counts against the existing per-user device limit; it does not create a separate seat.

In LeadGaurd Desktop on Windows, choose Chrome or Edge and click **Install extension in LeadGaurd browser**. LeadGaurd downloads and verifies the common ZIP, extracts it into the current user's application-data folder, and starts its separate LeadGaurd-managed browser profile with the extension loaded. It does not change or install into the user's ordinary Chrome/Edge profiles. If that managed browser is already open, LeadGaurd restarts it to load the prepared extension.

## Development or managed installation

1. For a Windows test, use **Install extension in LeadGaurd browser** in Desktop; no Developer mode or folder selection is needed in that isolated profile.
2. To test in an ordinary Chrome/Edge profile, install the common ZIP using **Load unpacked** (Developer mode and the browser's one-time approval are required).
3. On macOS, open the extension popup and enter only the company license key. On Windows, continue using LeadGaurd Desktop to pair as before.

The isolated Windows test profile uses Chrome/Edge's command-line extension loading option and does not automate or alter the user's ordinary profile. Installing an unpacked extension in an ordinary profile still requires Developer mode and a one-time manual folder selection; a desktop app cannot silently approve it. This is not a consumer-friendly Chrome Web Store installation. A license key is a bearer credential: anyone who obtains it may attempt to register a browser under the company administrator until the key is rotated or the administrator revokes the license/browser.

### Local Mac testing

From the repository root, run `npm --prefix desktop run build:extension:local`. This creates an unpacked development build in `desktop/extension/.local-build` that only connects to `http://localhost:3000`; it does not change the customer ZIP or its release metadata. Start the local Next.js app with `npm run dev`, then in Chrome or Edge open the extensions page, enable Developer mode, choose **Load unpacked**, and select that folder. Sign in through the extension popup using a test company license and account. The local API still requires a working local `.env`/database configuration. Remove the local extension from the browser when finished.

## Detection and privacy boundaries

- The extension injects only on the supported ChatGPT, Claude, Gemini, Copilot/Bing, and Perplexity host patterns in `manifest.json`.
- Prompt text is scanned locally using the same engine and company policy as the desktop scanner. By default, the extension sends only the hostname and bounded event metadata for blocked submissions; it does not send prompt text or excerpts.
- On those supported sites, selected or dropped PDF, DOCX, XLSX, PPTX, common text/CSV, and supported image files are scanned locally before the extension resumes the upload event. Documents use local text extraction and English OCR; no file bytes, extracted text, or filenames are sent to LeadGaurd. Activity records may include the file count and normalized file extensions only. Legacy binary XLS files are not supported and are stopped rather than uploaded unscanned.
- File scanning is capped at 15 MB per file, 10 files per selection, 30 PDF pages, and bounded image/archive processing. Unsupported, encrypted, corrupt, oversized, empty, or otherwise unreadable files are stopped instead of being allowed through unscanned. Scanned PDFs/documents with image content are OCR-checked. This is limited to browser file selection/drop events on the listed AI-site pages; site UI changes, synthetic-event handling, browser-native routes, other browsers, and content submitted outside those page interfaces can limit or prevent coverage. The desktop app's browser setup relies on this same extension being loaded and active; the desktop app alone does not inspect arbitrary browser uploads.
- A company administrator can explicitly enable **Log redacted AI prompt previews** in the dashboard. When enabled, the extension records allowed and blocked submission attempts with a preview redacted by built-in and company-defined rules locally and rechecked server-side. This may still include confidential text that does not match a configured rule; the setting is off by default and should be enabled only with appropriate employee notice and company approval.
- Submission interception is best-effort on supported page forms, send buttons, and Enter-to-submit. Websites can change their UI, and this cannot protect unsupported pages, browser-native routes, other browsers, or content submitted through non-page interfaces.
- The extension requires Chrome/Edge permission to run on the listed AI-site domains and access to the LeadGaurd API. It does not use native messaging or a browser extension companion host.
- Server heartbeats run every five minutes. License, subscription, user-seat, or device revocation disables protection on the next successful heartbeat. During a network outage, the last policy may remain active for the account's configured offline grace period; remote revocation cannot be learned while offline.
- The extension runs as a user-level browser client. It is not tamper-proof against a local administrator or a user who deliberately modifies/removes the extension.

## Store publication requirements

Chrome Web Store publishing still requires a publisher account, review, final permissions/privacy disclosures, and the assigned store listing ID. Edge Add-ons publication is a separate manual submission. No store listing, approval, or managed-install deployment is created by this repository.
