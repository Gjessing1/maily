import { AppUpdater, parseRelease, type AppRelease, type UpdaterShell } from './app-updater';

interface NativeAppInfo {
  serverUrl: string;
  versionName: string;
  versionCode: number;
}

/**
 * What the shell reports about background notifications on this device.
 *
 * - `enabled` — the shell holds a push credential, i.e. it is asking Maily for new mail
 *   on its own schedule. This, not a web-side flag, is the truth: app data can be
 *   cleared, and an APK reinstall starts with nothing.
 * - `granted` — Android's POST_NOTIFICATIONS answer. Revocable from system settings at
 *   any time, without telling the app.
 */
export interface NativePushStatus {
  enabled: boolean;
  granted: boolean;
}

/** One attachment, addressed so the shell can fetch and open it itself. */
export interface NativeFileRequest {
  /** Absolute URL of the bytes on this maily server. */
  url: string;
  /** The sender's filename — what the file is saved and offered as. */
  filename: string;
  mimeType?: string | null;
  /** maily's own bearer token, when in-app login is in use rather than an SSO gateway. */
  authorization?: string | null;
}

interface MailyNativePlugin extends UpdaterShell {
  getInfo(): Promise<NativeAppInfo>;
  configureServer(options: { serverUrl: string }): Promise<void>;
  openExternal(options: { url: string }): Promise<void>;
  setSystemBarsColor(options: { color: string }): Promise<void>;
  enablePush(options: { token: string }): Promise<NativePushStatus>;
  disablePush(): Promise<{ token: string | null }>;
  pushStatus(): Promise<NativePushStatus>;
  openFile(options: NativeFileRequest): Promise<void>;
  /** APK 0.5.0+. */
  shareFile?(options: NativeFileRequest): Promise<void>;
  /** APK 0.5.0+. `savedAs` null: Android < 10, the share sheet was offered instead. */
  saveFile?(options: NativeFileRequest): Promise<{ savedAs: string | null }>;
}

/**
 * Capacitor 8's built-in system-bars plugin (part of `@capacitor/core`, always
 * registered by the bridge). Its style names the *background* the bars sit on, so
 * the system paints the inverse onto it: 'LIGHT' asks for dark clock/wifi/battery
 * icons, 'DARK' for white ones.
 */
interface SystemBarsPlugin {
  setStyle(options: { style: 'LIGHT' | 'DARK' }): Promise<void>;
}

interface CapacitorPlugins {
  MailyNative?: MailyNativePlugin;
  SystemBars?: SystemBarsPlugin;
}

function capacitorPlugins(): CapacitorPlugins | null {
  const host = globalThis as typeof globalThis & {
    Capacitor?: { Plugins?: CapacitorPlugins };
  };
  return host.Capacitor?.Plugins ?? null;
}

function nativePlugin(): MailyNativePlugin | null {
  return capacitorPlugins()?.MailyNative ?? null;
}

export function isNativeAndroid(): boolean {
  return nativePlugin() !== null;
}

export async function getNativeAppInfo(): Promise<NativeAppInfo | null> {
  return nativePlugin()?.getInfo() ?? null;
}

export async function configureNativeServer(serverUrl: string): Promise<void> {
  const plugin = nativePlugin();
  if (!plugin) throw new Error('Android bridge is unavailable');
  await plugin.configureServer({ serverUrl });
}

export async function openNativeExternal(url: string): Promise<void> {
  const plugin = nativePlugin();
  if (!plugin) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  await plugin.openExternal({ url });
}

/**
 * Ask the shell to download one attachment and open it with a real app.
 *
 * The shell fetches it rather than being handed the bytes: nothing in a WebView can
 * save a `blob:`, and an attachment is routinely large enough that base64 across the
 * bridge would stall the UI. It sends the WebView's own cookies with the request, which
 * is what authenticates it behind the SSO gateway.
 *
 * Returns false when this shell cannot do it — off Android, or on an APK older than the
 * method, since the web app is served from the server and can be newer than the
 * installed APK. A genuine failure (no network, no app that opens the type) rejects, so
 * the caller can say so rather than leave a tap looking ignored.
 */
export async function openNativeFile(request: NativeFileRequest): Promise<boolean> {
  const plugin = nativePlugin();
  if (!plugin?.openFile) return false;
  await plugin.openFile(request);
  return true;
}

/** Whether this shell can put an attachment on the share sheet (APK 0.5.0+). */
export function canShareNativeFile(): boolean {
  return typeof nativePlugin()?.shareFile === 'function';
}

/**
 * Ask the shell to download one attachment and offer it to Android's share sheet.
 * Returns false on a shell without the method (an APK older than the web app).
 */
export async function shareNativeFile(request: NativeFileRequest): Promise<boolean> {
  const plugin = nativePlugin();
  if (!plugin?.shareFile) return false;
  await plugin.shareFile(request);
  return true;
}

/**
 * Ask the shell to save one attachment into the phone's Downloads. Resolves the name it
 * was saved under; null when the shell offered the share sheet instead (Android < 10);
 * `false` on a shell without the method.
 */
export async function saveNativeFile(request: NativeFileRequest): Promise<string | null | false> {
  const plugin = nativePlugin();
  if (!plugin?.saveFile) return false;
  return (await plugin.saveFile(request)).savedAs;
}

/**
 * Hand the shell a push credential and start its notification service.
 *
 * All of these are *method calls*, deliberately — never Capacitor listeners. Maily is
 * served from a remote origin, where plugin listener registration never takes hold (the
 * same trap that broke Android Back), so anything delivered as an event would never
 * arrive. Asking and answering in one promise depends on nothing but the bridge call
 * that is already working.
 *
 * The secret is stored on the native side and nowhere else: the shell asks
 * `/api/push/pending` long after this WebView is gone, so it must own it, and one copy is
 * one place to revoke. Returns null off Android, or on an APK too old to have the method
 * — the web app can be newer than the installed shell.
 */
export async function enableNativePush(token: string): Promise<NativePushStatus | null> {
  const plugin = nativePlugin();
  if (!plugin?.enablePush) return null;
  try {
    return await plugin.enablePush({ token });
  } catch {
    // Permission dialog dismissed, or the shell could not arm its background check.
    return null;
  }
}

/**
 * Stop the notification service and forget the credential, resolving with the secret it
 * dropped so the caller can revoke the matching server row. Null when there was nothing
 * stored, or on an APK that predates the method.
 */
export async function disableNativePush(): Promise<string | null> {
  const plugin = nativePlugin();
  if (!plugin?.disablePush) return null;
  try {
    return (await plugin.disablePush()).token;
  } catch {
    return null;
  }
}

/** What the shell currently believes about notifications here. Null when it can't say. */
export async function nativePushStatus(): Promise<NativePushStatus | null> {
  const plugin = nativePlugin();
  if (!plugin?.pushStatus) return null;
  try {
    return await plugin.pushStatus();
  } catch {
    return null;
  }
}

/** The app background the bars sit against, as the `#rrggbb` the native side parses. */
function themeBackground(): string | null {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim();
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  // The production CSS optimizer can shorten hex colours.
  if (/^#[0-9a-f]{3}$/i.test(value)) return value.replace(/([0-9a-f])/gi, '$1$1');
  return null;
}

/**
 * Match Android's status and navigation bars to the resolved app theme, so the
 * system-painted clock, wifi and battery icons stay legible. Two halves:
 *
 * - **Icons** — only the app can tell the system whether what sits behind them is
 *   light or dark. Capacitor's own default follows the *OS* night mode, which is
 *   wrong whenever the in-app theme pref overrides it (dark app on a light phone
 *   paints dark icons onto a near-black bar, and vice versa).
 * - **Bar background** — whatever shows behind the bars when the WebView does not
 *   reach under them: the opaque bars below Android 15, and the window decor that
 *   Capacitor exposes when it insets the WebView instead (an older WebView, or a
 *   page without `viewport-fit=cover`). Set second, because `setStyle` repaints
 *   the decor from the Android theme on its way through.
 *
 * Failures are swallowed: the web app is served from the server and can be newer
 * than the installed APK, where `setSystemBarsColor` does not exist yet.
 */
export async function applyNativeSystemBars(theme: 'dark' | 'light'): Promise<void> {
  const plugins = capacitorPlugins();
  if (!plugins) return;
  const background = themeBackground();
  try {
    await plugins.SystemBars?.setStyle({ style: theme === 'light' ? 'LIGHT' : 'DARK' });
    if (background) await plugins.MailyNative?.setSystemBarsColor({ color: background });
  } catch {
    // An APK older than the web app, or a platform without the bridge.
  }
}

/**
 * Claim the Android system Back press by answering the native shell's question.
 *
 * The shell asks the page directly — it evaluates `window.mailyBack()` in the WebView
 * on every press — rather than delivering the press through a Capacitor listener.
 * Maily is served from a remote origin, so a plain global is the one channel that does
 * not depend on the bridge's plugin JS having been injected into this document and on
 * an asynchronous listener registration having completed before the press arrives.
 *
 * `handler` must answer **synchronously**: true when it consumed the press, false when
 * the app is at its root and the shell should leave Maily. A page that installs nothing
 * (the SSO detour, the connection-error page, a WebView whose JS has not booted) leaves
 * the global undefined, and the shell falls back to its own WebView history.
 *
 * Returns the uninstall. Harmless on the web, where nothing calls the global.
 */
export function setNativeBackHandler(handler: () => boolean): () => void {
  const host = globalThis as typeof globalThis & { mailyBack?: () => boolean };
  host.mailyBack = handler;
  return () => {
    if (host.mailyBack === handler) delete host.mailyBack;
  };
}

/**
 * Let the Android shell route a tapped new-mail notification into the running app.
 *
 * Same remote-origin-safe channel as Back: the shell evaluates
 * `window.mailyOpenMessage(id)` in the WebView rather than delivering an event through
 * a Capacitor listener, which would never have registered on this origin. `handler`
 * answers **synchronously** — true when it took the navigation, so the shell leaves the
 * document alone; anything else and the shell falls back to loading `/m/:id`, throwing
 * away app state. A page that installs nothing (the SSO detour, the error page) gets
 * that fallback, which is the right outcome there.
 *
 * Returns the uninstall. Harmless on the web, where nothing calls the global.
 */
export function setNativeMessageOpener(handler: (messageId: string) => boolean): () => void {
  const host = globalThis as typeof globalThis & {
    mailyOpenMessage?: (messageId: string) => boolean;
  };
  host.mailyOpenMessage = handler;
  return () => {
    if (host.mailyOpenMessage === handler) delete host.mailyOpenMessage;
  };
}

/**
 * Let the Android shell start a message in the running app — a `mailto:` link tapped in
 * another app, or text shared to Maily. Same channel and contract as
 * {@link setNativeMessageOpener}: the shell evaluates `window.mailyOpenCompose(mailto)`
 * with a complete `mailto:` URL, and anything but a synchronous true makes it load
 * `/compose?mailto=…` instead.
 *
 * Returns the uninstall. Harmless on the web, where nothing calls the global.
 */
export function setNativeComposeOpener(handler: (mailto: string) => boolean): () => void {
  const host = globalThis as typeof globalThis & {
    mailyOpenCompose?: (mailto: string) => boolean;
  };
  host.mailyOpenCompose = handler;
  return () => {
    if (host.mailyOpenCompose === handler) delete host.mailyOpenCompose;
  };
}

/**
 * Let the Android shell report the device's light/dark mode to the theme store.
 *
 * Same remote-origin-safe channel as Back and notification opens: the shell evaluates
 * `window.mailySystemTheme('dark' | 'light')` in the WebView. It has to, because the
 * activity is deliberately not recreated when the device flips (MailyTheme.java) and a
 * WebView is then free to leave an already-loaded page on the mode it launched in —
 * which is what left the APK on yesterday's theme until it was force-closed.
 *
 * Returns the uninstall. Harmless on the web, where nothing calls the global.
 */
export function setNativeSystemThemeHandler(
  handler: (theme: 'dark' | 'light') => void,
): () => void {
  const host = globalThis as typeof globalThis & {
    mailySystemTheme?: (theme: 'dark' | 'light') => void;
  };
  host.mailySystemTheme = handler;
  return () => {
    if (host.mailySystemTheme === handler) delete host.mailySystemTheme;
  };
}

let updater: AppUpdater | null | undefined;

/**
 * The in-app update for the native shell, or null off Android. One per page. An APK that
 * predates the installer has no installUpdate, so Update hands the APK to the system
 * browser as before.
 */
export function nativeAppUpdater(): AppUpdater | null {
  if (updater !== undefined) return updater;
  const plugin = nativePlugin();
  if (!plugin) {
    updater = null;
    return updater;
  }
  updater = new AppUpdater({
    shell: plugin,
    installedVersionCode: async () => (await plugin.getInfo()).versionCode,
    fetchRelease: fetchPublishedRelease,
    legacyDownload: (release: AppRelease) => plugin.openExternal({ url: release.apkUrl }),
  });
  return updater;
}

async function fetchPublishedRelease(): Promise<AppRelease | null> {
  const response = await fetch('/api/app/version', { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseRelease(await response.json(), window.location.origin);
}
