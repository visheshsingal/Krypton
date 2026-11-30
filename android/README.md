# LeakGaurd Android app

LeakGaurd Protection is a separate Android app package; installing it does not update or replace an earlier LeakGaurd Android app. It uses a custom, user-enabled input method (keyboard) to check text as it is typed. The app signs in to the LeakGaurd service, activates the device, and refreshes the administrator policy and schedule. Recognized sensitive values are blocked locally without an allow-once option. Redacted prompt previews are enabled by default and can be disabled by the company administrator. When enabled, supported submitted prompts and blocked prompts are sent over HTTPS with matched values redacted on-device and checked again server-side before storage; other confidential information may remain.

## Set up the keyboard

1. Install and open LeakGaurd, then sign in with the employee account.
2. Tap **Enable LeakGaurd keyboard** and enable it in Android's input-method settings.
3. Return to LeakGaurd, tap **Select LeakGaurd keyboard**, and choose it as the active keyboard.
4. Confirm the app reports that policy is active. The keyboard displays whether checks are active whenever it is open.

The keyboard compares text entered through it against common API-key, private-key, database-URL, and labeled-password patterns, plus recognizable email, phone, Aadhaar, PAN, SSN, and valid payment-card number formats. Secret and PII checks follow the corresponding administrator policy switches. When a match is found, the matching value is removed immediately and cannot be allowed once. Password-entry fields and LeakGaurd's own sign-in fields are not scanned.

Ordinary questions are intentionally allowed. This on-device pattern detector does not understand prompt meaning or identify every confidential business detail, and is not a semantic classifier. Use the synthetic test phrase in the app to confirm that detection removes the sensitive value.

Policy timing uses the administrator's schedule and server time. The app refreshes policy on sign-in and periodically while the keyboard is in use. A reboot or expired offline validation requires the app to reconnect before policy is considered active. The app has an explicit **Switch account** action; signing out records the device and server timestamp. A later employee can sign in to the same device, and the dashboard records the account change.

## Important coverage limits

This is not device-wide or tamper-proof enforcement. Android requires the user to enable and select LeakGaurd as the keyboard. Text entered with another keyboard, pasted from the clipboard, dictated, inserted by an app, or entered into a custom editor may not be inspected. The app does not block clipboard paste. Submission activity is reported only for supported keyboard submit actions, not every app-specific send button. Do not rely on this keyboard as the only control for protecting secrets.

The app sends account, device, and policy requests to the LeakGaurd API. It does not send text as it is typed or raw matched secret values. If redacted prompt previews are enabled by company policy, supported submitted prompts and blocked prompts are sent as redacted previews. Use synthetic values for testing, never real credentials.

## Build a local debug APK

Requirements: JDK 17+, Android SDK Platform 35, Android SDK Build-Tools 35.0.0, and Android SDK Command-line Tools. Configure `ANDROID_HOME` and `JAVA_HOME`, then run:

```sh
cd android
./gradlew assembleDebug
```

The local debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`. This command does not publish or copy the APK to the website. The APK is debug-signed for development and testing only; production distribution requires protected release signing and the relevant privacy and store review.

## Manual app testing

1. Install the debug APK, open LeakGaurd, and sign in using a test account.
2. Enable and select LeakGaurd keyboard in Android settings.
3. Confirm the keyboard reports the administrator policy as active.
4. In a test text field, type the dashboard sample `My password is Demo-Pass-123!` or a synthetic API key such as `sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456`. Confirm the detected value is removed immediately.
5. Test the administrator schedule outside and inside its active window, and verify policy status changes accordingly.
6. Confirm password fields are identified as not scanned.

Use only synthetic values and test accounts.
