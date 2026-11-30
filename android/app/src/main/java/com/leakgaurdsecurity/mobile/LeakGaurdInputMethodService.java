package com.leakgaurdsecurity.mobile;

import android.inputmethodservice.InputMethodService;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.graphics.drawable.GradientDrawable;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
public final class LeakGaurdInputMethodService extends InputMethodService {
    private static final int BLUE = 37;
    private static final int INK = 15;
    private static final int MUTED = 100;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private LinearLayout keyboard;
    private TextView banner;
    private boolean secureField;
    private boolean ownAppField;
    private boolean shifted;
    private boolean symbols;
    private boolean inputActive;
    private long lastHeartbeatElapsed;
    private long lastBlockedReportElapsed;
    private final Runnable heartbeatLoop = new Runnable() {
        @Override
        public void run() {
            if (!inputActive) return;
            requestHeartbeatIfNeeded();
            handler.postDelayed(this, 5 * 60 * 1000L);
        }
    };

    @Override
    public View onCreateInputView() {
        keyboard = new LinearLayout(this);
        keyboard.setOrientation(LinearLayout.VERTICAL);
        keyboard.setPadding(dp(8), dp(7), dp(8), dp(7));
        keyboard.setBackgroundColor(android.graphics.Color.WHITE);

        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(8), 0, dp(8), 0);
        banner = new TextView(this);
        banner.setText("LEAKGAURD  ·  ON-DEVICE CHECK");
        banner.setTextSize(11);
        banner.setTypeface(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD);
        banner.setTextColor(color(MUTED));
        banner.setGravity(Gravity.CENTER_VERTICAL);
        header.addView(banner, new LinearLayout.LayoutParams(-1, dp(34)));
        keyboard.addView(header, new LinearLayout.LayoutParams(-1, dp(34)));

        rebuildKeys();
        updateBanner();
        return keyboard;
    }

    @Override
    public void onStartInput(EditorInfo attribute, boolean restarting) {
        super.onStartInput(attribute, restarting);
        int variation = attribute == null ? 0 : attribute.inputType & InputType.TYPE_MASK_VARIATION;
        ownAppField = attribute != null
                && getPackageName().equals(attribute.packageName);
        secureField = attribute != null && (
                variation == InputType.TYPE_TEXT_VARIATION_PASSWORD
                        || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                        || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
                        || variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
        );
        if (keyboard != null) {
            updateBanner();
        }
        inputActive = true;
        requestHeartbeatIfNeeded();
        handler.removeCallbacks(heartbeatLoop);
        handler.postDelayed(heartbeatLoop, 5 * 60 * 1000L);
    }

    @Override
    public void onFinishInput() {
        inputActive = false;
        handler.removeCallbacks(heartbeatLoop);
        super.onFinishInput();
    }

    @Override
    public void onDestroy() {
        networkExecutor.shutdownNow();
        super.onDestroy();
    }

    private void addRow(String[] labels) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams rowParams = new LinearLayout.LayoutParams(-1, dp(47));
        rowParams.topMargin = dp(4);
        keyboard.addView(row, rowParams);

        for (String label : labels) {
            Button key = new Button(this);
            key.setTag(label);
            key.setText(label.equals("space") ? "" : label);
            key.setTextSize(label.length() > 1 ? 12 : 17);
            key.setTextColor(color(INK));
            key.setAllCaps(false);
            key.setPadding(0, 0, 0, 0);
            key.setMinWidth(0);
            key.setMinimumWidth(0);
            key.setMinHeight(0);
            key.setMinimumHeight(0);
            key.setBackground(keyBackground(label));
            LinearLayout.LayoutParams keyParams = new LinearLayout.LayoutParams(0, -1, keyWeight(label));
            keyParams.setMargins(dp(2), dp(1), dp(2), dp(1));
            row.addView(key, keyParams);

            if (label.equals("space")) {
                key.setText("English (US)");
                key.setTextSize(10);
                key.setTextColor(color(MUTED));
                key.setOnClickListener(view -> typeText(" "));
            } else if (label.equals("enter")) {
                key.setText(enterLabel());
                key.setOnClickListener(view -> sendEnter());
            } else if (label.equals("⌫")) {
                key.setOnClickListener(view -> deleteCharacter());
            } else if (label.equals("⇧")) {
                key.setOnClickListener(view -> {
                    shifted = !shifted;
                    updateKeys();
                });
            } else if (label.equals("?123")) {
                key.setOnClickListener(view -> {
                    symbols = true;
                    rebuildKeys();
                });
            } else if (label.equals("ABC")) {
                key.setOnClickListener(view -> {
                    symbols = false;
                    rebuildKeys();
                });
            } else {
                key.setOnClickListener(view -> {
                    typeText(shifted ? label.toUpperCase() : label);
                    if (shifted) {
                        shifted = false;
                        updateKeys();
                    }
                });
            }
        }
    }

    private void updateKeys() {
        if (keyboard == null) return;
        for (int rowIndex = 0; rowIndex < keyboard.getChildCount(); rowIndex++) {
            View child = keyboard.getChildAt(rowIndex);
            if (!(child instanceof LinearLayout row)) continue;
            for (int keyIndex = 0; keyIndex < row.getChildCount(); keyIndex++) {
                View key = row.getChildAt(keyIndex);
                if (key instanceof Button button) {
                    String value = button.getTag() instanceof String ? (String) button.getTag() : "";
                    if (value.length() == 1 && Character.isLetter(value.charAt(0))) {
                        button.setText(shifted ? value.toUpperCase() : value.toLowerCase());
                    }
                }
            }
        }
    }

    private void rebuildKeys() {
        if (keyboard == null) return;
        while (keyboard.getChildCount() > 1) keyboard.removeViewAt(1);
        if (symbols) {
            addRow(new String[]{"1", "2", "3", "4", "5", "6", "7", "8", "9", "0"});
            addRow(new String[]{"@", "#", "$", "%", "&", "-", "+", "(", ")"});
            addRow(new String[]{"=", "*", "\"", "'", ":", ";", "!", "?", "⌫"});
            addRow(new String[]{"ABC", ",", "space", ".", "enter"});
        } else {
            addRow(new String[]{"q", "w", "e", "r", "t", "y", "u", "i", "o", "p"});
            addRow(new String[]{"a", "s", "d", "f", "g", "h", "j", "k", "l"});
            addRow(new String[]{"⇧", "z", "x", "c", "v", "b", "n", "m", "⌫"});
            addRow(new String[]{"?123", ",", "space", ".", "enter"});
        }
    }

    private void typeText(String value) {
        InputConnection connection = getCurrentInputConnection();
        if (connection == null) return;
        connection.commitText(value, 1);
        inspectCurrentText();
    }

    private boolean inspectCurrentText() {
        if (secureField || ownAppField || !AndroidPolicy.isActive(this)) {
            updateBanner();
            return false;
        }
        InputConnection connection = getCurrentInputConnection();
        if (connection == null) return false;
        CharSequence before = connection.getTextBeforeCursor(1024, 0);
        if (before == null || before.length() == 0) return false;
        LocalSensitiveDataDetector.Detection detection = LocalSensitiveDataDetector.find(
                before.toString(),
                AndroidPolicy.isSecretDetectionEnabled(this),
                AndroidPolicy.isPiiDetectionEnabled(this)
        );
        if (detection == null && hasPrivateKeyFooter(before.toString())) {
            CharSequence fullBefore = connection.getTextBeforeCursor(5000, 0);
            if (fullBefore != null) {
                detection = LocalSensitiveDataDetector.find(
                        fullBefore.toString(),
                        AndroidPolicy.isSecretDetectionEnabled(this),
                        AndroidPolicy.isPiiDetectionEnabled(this)
                );
            }
        }
        if (detection != null
                && connection.deleteSurroundingText(detection.matchedText.length(), 0)) {
            showBlockedNotice(detection.category);
            reportBlockedAttempt(detection.category, before.toString(), detection);
            return true;
        }
        updateBanner();
        return false;
    }

    private boolean hasPrivateKeyFooter(String text) {
        return text.endsWith("-----END PRIVATE KEY-----")
                || text.endsWith("-----END RSA PRIVATE KEY-----")
                || text.endsWith("-----END EC PRIVATE KEY-----")
                || text.endsWith("-----END OPENSSH PRIVATE KEY-----");
    }

    private void showBlockedNotice(String category) {
        banner.setText(category + " detected · blocked");
        banner.setTextColor(android.graphics.Color.rgb(185, 28, 28));
    }

    private void updateBanner() {
        if (banner == null) return;
        if (secureField) {
            banner.setText("PASSWORD FIELD · CHECKS PAUSED");
            banner.setTextColor(color(MUTED));
        } else if (ownAppField) {
            banner.setText("LEAKGAURD SIGN-IN · CHECKS PAUSED");
            banner.setTextColor(color(MUTED));
        } else if (AndroidPolicy.isActive(this)) {
            boolean secrets = AndroidPolicy.isSecretDetectionEnabled(this);
            boolean pii = AndroidPolicy.isPiiDetectionEnabled(this);
            String coverage = secrets && pii ? "SECRETS + PII"
                    : secrets ? "SECRETS"
                    : pii ? "PII"
                    : "CHECKS DISABLED BY ADMIN";
            banner.setText(secrets || pii
                    ? "ACTIVE · " + coverage + " CHECKED LOCALLY"
                    : "POLICY ACTIVE · " + coverage);
            banner.setTextColor(color(BLUE));
        } else {
            banner.setText("PROTECTION INACTIVE · TEXT CHECKS PAUSED");
            banner.setTextColor(android.graphics.Color.rgb(180, 83, 9));
        }
    }

    private void deleteCharacter() {
        InputConnection connection = getCurrentInputConnection();
        if (connection != null) {
            connection.deleteSurroundingText(1, 0);
            updateBanner();
        }
    }

    private void sendEnter() {
        if (inspectCurrentText()) return;
        InputConnection connection = getCurrentInputConnection();
        if (connection == null) return;
        EditorInfo info = getCurrentInputEditorInfo();
        reportSubmittedText(connection, info);
        if (info != null) {
            int action = info.actionId != 0
                    ? info.actionId
                    : info.imeOptions & EditorInfo.IME_MASK_ACTION;
            if (action == EditorInfo.IME_ACTION_SEND
                    || action == EditorInfo.IME_ACTION_GO
                    || action == EditorInfo.IME_ACTION_DONE) {
                connection.performEditorAction(action);
                return;
            }
            if (action == EditorInfo.IME_ACTION_NEXT || action == EditorInfo.IME_ACTION_SEARCH) return;
        }
        connection.sendKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER));
        connection.sendKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER));
    }

    private void reportBlockedAttempt(
            String category,
            String prompt,
            LocalSensitiveDataDetector.Detection detection) {
        long now = SystemClock.elapsedRealtime();
        if (now - lastBlockedReportElapsed < 2_000) return;
        lastBlockedReportElapsed = now;
        EditorInfo info = getCurrentInputEditorInfo();
        String targetApp = info == null || info.packageName == null
                ? "Android app"
                : info.packageName;
        String eventCategory = category.startsWith("Possible ")
                || category.equals("Email address")
                || category.equals("Phone number") ? "pii" : "password";
        String redactedPreview = AndroidPolicy.isRedactedPromptLoggingEnabled(this)
                ? LocalSensitiveDataDetector.redact(prompt, detection)
                : null;
        networkExecutor.execute(() -> {
            try {
                LeakGaurdApi.reportBlockedText(this, targetApp, eventCategory, redactedPreview);
            } catch (Exception error) {
                android.util.Log.w("LeakGaurdAndroid", "Could not report a blocked-text event: " + error.getMessage());
            }
        });
    }

    private void reportSubmittedText(InputConnection connection, EditorInfo info) {
        if (secureField || ownAppField || !AndroidPolicy.isRedactedPromptLoggingEnabled(this)) return;
        if (info != null) {
            int action = info.actionId != 0
                    ? info.actionId
                    : info.imeOptions & EditorInfo.IME_MASK_ACTION;
            if (action == EditorInfo.IME_ACTION_NEXT || action == EditorInfo.IME_ACTION_SEARCH) return;
        }
        CharSequence before = connection.getTextBeforeCursor(5000, 0);
        if (before == null || before.toString().trim().isEmpty()) return;
        String targetApp = info == null || info.packageName == null
                ? "Android app"
                : info.packageName;
        String submittedText = before.toString();
        networkExecutor.execute(() -> {
            try {
                LeakGaurdApi.reportPromptSubmission(this, targetApp, submittedText);
            } catch (Exception error) {
                android.util.Log.w("LeakGaurdAndroid", "Could not report Android text activity: " + error.getMessage());
            }
        });
    }

    private String enterLabel() {
        EditorInfo info = getCurrentInputEditorInfo();
        if (info == null) return "↵";
        switch (info.imeOptions & EditorInfo.IME_MASK_ACTION) {
            case EditorInfo.IME_ACTION_GO:
                return "Go";
            case EditorInfo.IME_ACTION_SEARCH:
                return "Search";
            case EditorInfo.IME_ACTION_SEND:
                return "Send";
            case EditorInfo.IME_ACTION_NEXT:
                return "Next";
            case EditorInfo.IME_ACTION_DONE:
                return "Done";
            default:
                return "↵";
        }
    }

    private void requestHeartbeatIfNeeded() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastHeartbeatElapsed < 5 * 60 * 1000L) return;
        lastHeartbeatElapsed = now;
        networkExecutor.execute(() -> {
            try {
                LeakGaurdApi.refreshPolicy(this);
                handler.post(this::updateBanner);
            } catch (Exception error) {
                android.util.Log.w("LeakGaurdAndroid", "Keyboard policy refresh failed: " + error.getMessage());
                handler.post(this::updateBanner);
            }
        });
    }

    private float keyWeight(String label) {
        if (label.equals("space")) return 5f;
        if (label.equals("enter") || label.equals("?123") || label.equals("⇧") || label.equals("⌫")) return 1.5f;
        return 1f;
    }

    private GradientDrawable keyBackground(String label) {
        int fill = android.graphics.Color.WHITE;
        int stroke = android.graphics.Color.rgb(226, 232, 240);
        if (label.equals("enter")) {
            fill = android.graphics.Color.rgb(219, 234, 254);
            stroke = android.graphics.Color.rgb(191, 219, 254);
        } else if (label.equals("⇧") || label.equals("⌫") || label.equals("?123") || label.equals("ABC")) {
            fill = android.graphics.Color.rgb(226, 232, 240);
            stroke = fill;
        }
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(fill);
        drawable.setCornerRadius(dp(7));
        drawable.setStroke(dp(1), stroke);
        return drawable;
    }

    private int color(int value) {
        if (value == BLUE) return android.graphics.Color.rgb(37, 99, 235);
        if (value == INK) return android.graphics.Color.rgb(15, 23, 42);
        return android.graphics.Color.rgb(100, 116, 139);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
