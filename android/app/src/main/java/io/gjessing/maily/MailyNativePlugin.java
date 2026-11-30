package io.gjessing.maily;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import android.view.Window;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import android.webkit.CookieManager;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(
    name = "MailyNative",
    permissions = {
        @Permission(alias = MailyNativePlugin.NOTIFICATIONS, strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class MailyNativePlugin extends Plugin {
    private final ExecutorService updateThread = Executors.newSingleThreadExecutor();
    private final AtomicBoolean updating = new AtomicBoolean(false);
    private AppUpdater updater;
    static final String NOTIFICATIONS = "notifications";
    private static final String PLUGIN_TAG = "MailyNative";
    private MailyNavigation navigation;
    private Integer systemBarsColor;

    @Override
    public void load() {
        updater = new AppUpdater(getContext());
        if (getActivity() != null) getActivity().runOnUiThread(this::disableSystemBarScrims);
        String serverUrl = MailyPreferences.getServerUrl(getContext());
        if (serverUrl != null) navigation = new MailyNavigation(serverUrl);
        // Opening Maily is the reliable moment to re-arm the mail check: the receiver
        // covers reboots and updates, but nothing covers an alarm the system dropped —
        // force-stopping the app cancels every alarm it had set, and only launching it
        // again can restore them. A no-op unless this device holds a credential.
        MailyPushAlarm.enable(getContext());
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        return navigation != null && navigation.shouldAllow(url) ? false : null;
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("serverUrl", MailyPreferences.getServerUrl(getContext()));
            result.put("versionName", info.versionName == null ? "" : info.versionName);
            result.put("versionCode", PackageInfoCompat.getLongVersionCode(info));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not read app information", error);
        }
    }

    @PluginMethod
    public void configureServer(PluginCall call) {
        String normalized = MailyPreferences.normalizeServerUrl(call.getString("serverUrl"));
        if (normalized == null) {
            call.reject("Enter a root HTTPS URL, for example https://mail.gjessing.io");
            return;
        }
        MailyPreferences.setServerUrl(getContext(), normalized);
        call.resolve();
        getActivity().runOnUiThread(() -> getActivity().recreate());
    }

    /**
     * Paint whatever sits behind the system bars in the web app's own background
     * colour, so the status bar reads as part of Maily rather than a leftover strip
     * of the launch theme. What that "whatever" is depends on the release:
     *
     * - Android 15+ with WebView 140 or newer: the WebView itself draws under the
     *   bars, so nothing here is visible — but the call still costs nothing.
     * - Android 15+ with an older WebView, or any page without `viewport-fit=cover`
     *   (the SSO detour): Capacitor insets the WebView instead, and the strip that
     *   leaves behind shows the *decor* background.
     * - Below Android 15: the bars are opaque and keep the launch theme's colour.
     *
     * The icon appearance — what actually keeps the clock, wifi and battery visible —
     * is set by the web app through Capacitor's SystemBars plugin just before this.
     * That plugin repaints the decor background from the theme on every style change,
     * so this must run after it, and again whenever it re-applies itself.
     */
    @PluginMethod
    public void setSystemBarsColor(PluginCall call) {
        String raw = call.getString("color");
        final int color;
        try {
            color = Color.parseColor(raw == null ? "" : raw.trim());
        } catch (IllegalArgumentException error) {
            call.reject("Expected an #rrggbb colour, got: " + raw);
            return;
        }
        systemBarsColor = color;
        getActivity().runOnUiThread(this::paintSystemBars);
        call.resolve();
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        // SystemBars re-applies its style here, which resets the decor background to
        // the theme's. Restore the colour the web app asked for — a device night-mode
        // flip does not change an explicitly chosen in-app theme, so nothing else would.
        paintSystemBars();
    }

    /**
     * Stop Android painting its own contrast scrim over the system bars.
     *
     * Edge-to-edge is enforced from Android 15 (targetSdk 35+), and with three-button
     * navigation the system then lays a translucent grey band over the navigation bar
     * "for contrast" — on top of the app's own background, so no bar colour the app sets
     * can reach it. Maily already paints the area behind the bars in its theme background
     * and picks icon contrast to match, so the scrim only adds a bright strip.
     */
    private void disableSystemBarScrims() {
        if (getActivity() == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return;
        Window window = getActivity().getWindow();
        window.setNavigationBarContrastEnforced(false);
        window.setStatusBarContrastEnforced(false);
    }

    @SuppressWarnings("deprecation")
    private void paintSystemBars() {
        disableSystemBarScrims();
        if (systemBarsColor == null || getActivity() == null) return;
        int color = systemBarsColor;
        Window window = getActivity().getWindow();
        window.getDecorView().setBackgroundColor(color);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.setStatusBarColor(color);
            // Before Android 8.1 the gesture/button icons are always white, so a light
            // navigation bar would swallow them; leave it at the system dark.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                window.setNavigationBarColor(color);
            }
        }
    }

    /**
     * Turn on background notifications: store the credential the web app minted and arm
     * the alarm that asks Maily for new mail (MailyPushAlarm).
     *
     * A resolved *method call*, deliberately — not a Capacitor listener. Maily is served
     * from a remote origin, where plugin listener registration never takes hold (the same
     * trap that once broke Android Back), so anything delivered as an event would never
     * arrive. Asking and answering in one promise depends on nothing but the bridge call
     * that is already working.
     *
     * Resolves the same {@link #pushStatus} shape, so the web app can act on the outcome
     * without a second round trip: `granted=false` when the user declined the Android 13+
     * runtime permission, `enabled=false` when nothing was stored to run with. Never
     * rejects for either — those are states the web app explains, not errors.
     */
    @PluginMethod
    public void enablePush(PluginCall call) {
        String token = call.getString("token");
        if (token == null || token.isBlank()) {
            call.reject("A push credential is required");
            return;
        }
        if (MailyPreferences.getServerUrl(getContext()) == null) {
            call.reject("No Maily server is configured on this device");
            return;
        }
        MailyPreferences.setPushToken(getContext(), token);
        if (getPermissionState(NOTIFICATIONS) == PermissionState.GRANTED) {
            startPush(call);
            return;
        }
        // Below Android 13 notifications need no runtime grant, so the state above is
        // already GRANTED there and this only runs on 13+.
        requestPermissionForAlias(NOTIFICATIONS, call, "pushPermissionCallback");
    }

    @PermissionCallback
    private void pushPermissionCallback(PluginCall call) {
        if (getPermissionState(NOTIFICATIONS) != PermissionState.GRANTED) {
            // Keep nothing a declined permission would leave stranded: an unusable
            // credential here would make pushStatus claim notifications are on.
            MailyPreferences.setPushToken(getContext(), null);
            call.resolve(status());
            return;
        }
        startPush(call);
    }

    private void startPush(PluginCall call) {
        MailyPushNotifier.ensureChannels(getContext());
        MailyPushAlarm.enable(getContext());
        call.resolve(status());
    }

    /** Turn notifications off, resolving with the credential dropped so it can be revoked. */
    @PluginMethod
    public void disablePush(PluginCall call) {
        String token = MailyPreferences.getPushToken(getContext());
        MailyPreferences.setPushToken(getContext(), null);
        MailyPushAlarm.disable(getContext());
        JSObject result = new JSObject();
        result.put("token", token);
        call.resolve(result);
    }

    @PluginMethod
    public void pushStatus(PluginCall call) {
        call.resolve(status());
    }

    /**
     * `enabled` is "this device holds a credential and is asking" — there is no live
     * connection whose state could be reported, and a between-polls moment is not an off
     * state.
     */
    private JSObject status() {
        JSObject result = new JSObject();
        result.put("enabled", MailyPreferences.getPushToken(getContext()) != null);
        result.put("granted", getPermissionState(NOTIFICATIONS) == PermissionState.GRANTED);
        return result;
    }

    /**
     * Download one attachment and open it with an app that handles the type.
     *
     * The web app cannot do this itself in a WebView — `window.open` opens no popup and
     * nothing here can save a `blob:` — so the tap arrives as a bridge call instead, and
     * the shell fetches the bytes with the WebView's own cookies (MailyAttachments).
     *
     * Runs off the main thread: this is a network round trip plus a write, and the call
     * resolves only once a chooser has actually been offered, so the chip's spinner
     * measures the real work.
     */
    @PluginMethod
    public void openFile(PluginCall call) {
        runFileAction(call, "open", (url, filename, mimeType, authorization) -> {
            MailyAttachments.open(getContext(), url, filename, mimeType, authorization);
            return new JSObject();
        });
    }

    /** Download one attachment and offer it to the share sheet. Same threading as openFile. */
    @PluginMethod
    public void shareFile(PluginCall call) {
        runFileAction(call, "share", (url, filename, mimeType, authorization) -> {
            MailyAttachments.share(getContext(), url, filename, mimeType, authorization);
            return new JSObject();
        });
    }

    /**
     * Download one attachment into the phone's Downloads. Resolves `savedAs` with the name
     * it landed under, or null when this Android is too old for that and the share sheet
     * was offered instead (MailyAttachments.save).
     */
    @PluginMethod
    public void saveFile(PluginCall call) {
        runFileAction(call, "save", (url, filename, mimeType, authorization) -> {
            String savedAs = MailyAttachments.save(getContext(), url, filename, mimeType, authorization);
            JSObject result = new JSObject();
            result.put("savedAs", savedAs);
            return result;
        });
    }

    private interface FileAction {
        JSObject run(String url, String filename, String mimeType, String authorization) throws Exception;
    }

    /** Shared argument handling + background execution for the attachment actions. */
    private void runFileAction(PluginCall call, String verb, FileAction action) {
        String url = call.getString("url");
        if (url == null || url.isBlank()) {
            call.reject("An attachment URL is required");
            return;
        }
        String filename = call.getString("filename");
        String mimeType = call.getString("mimeType");
        String authorization = call.getString("authorization");
        getBridge().execute(() -> {
            try {
                call.resolve(action.run(url, filename, mimeType, authorization));
            } catch (Exception error) {
                Log.w(PLUGIN_TAG, "could not " + verb + " an attachment", error);
                String message = error.getMessage();
                call.reject(message == null || message.isBlank()
                    ? "Could not " + verb + " this attachment"
                    : message, error);
            }
        });
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String raw = call.getString("url");
        Uri uri = raw == null ? null : Uri.parse(raw);
        if (uri == null || (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme()))) {
            call.reject("Only HTTP(S) links can be opened");
            return;
        }
        try {
            getContext().startActivity(new Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (Exception error) {
            call.reject("No app can open this link", error);
        }
    }

    // In-app updates: check permission, download + verify + install, and the polled status.

    @PluginMethod
    public void updatePermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put("canInstall", updater.canInstall());
        call.resolve(result);
    }

    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        getActivity().startActivity(updater.installPermissionSettings());
        call.resolve();
    }

    /** Polled by the page while an update downloads and installs. */
    @PluginMethod
    public void updateStatus(PluginCall call) {
        JSObject result = new JSObject();
        result.put("copied", AppUpdater.copiedBytes());
        result.put("total", AppUpdater.totalBytes());
        result.put("result", AppUpdater.installResult());
        call.resolve(result);
    }

    /**
     * Downloads the published APK with the WebView's session cookie (so it works behind SSO),
     * verifies its size and SHA-256 and hands it to the package installer. Resolves once Android
     * has it; the page then polls updateStatus for the system installer's answer. Rejects with
     * code permission, download, verification, installer or busy.
     */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        String raw = call.getString("url");
        String sha256 = call.getString("sha256");
        long bytes = call.getData().optLong("bytes", -1);
        if (!isUpdateServer(raw)) {
            call.reject("Updates download only from the app's own server", "download");
            return;
        }
        if (!AppUpdater.isValidSha256(sha256) || bytes <= 0 || bytes > AppUpdater.MAX_APK_BYTES) {
            call.reject("The release manifest is invalid", "verification");
            return;
        }
        if (!updater.canInstall()) {
            call.reject("Installing apps isn't allowed yet", "permission");
            return;
        }
        if (!updating.compareAndSet(false, true)) {
            call.reject("An update is already running", "busy");
            return;
        }
        String cookie = CookieManager.getInstance().getCookie(raw);
        updateThread.execute(() -> {
            try {
                updater.downloadAndInstall(raw, sha256, bytes, cookie);
                call.resolve();
            } catch (AppUpdater.UpdateException error) {
                call.reject(error.getMessage(), error.code);
            } finally {
                updating.set(false);
            }
        });
    }

    /** Same scheme, host and port as the server this shell loads. */
    private boolean isUpdateServer(String raw) {
        String serverUrl = MailyPreferences.getServerUrl(getContext());
        if (raw == null || serverUrl == null) return false;
        Uri url = Uri.parse(raw);
        Uri server = Uri.parse(serverUrl);
        return server.getScheme() != null && server.getScheme().equalsIgnoreCase(url.getScheme()) &&
            server.getHost() != null && server.getHost().equalsIgnoreCase(url.getHost()) &&
            server.getPort() == url.getPort();
    }
}
