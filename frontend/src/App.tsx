import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { onSocketReconnect } from './api/socket';
import { useAuth } from './state/auth';
import { useAndroidBackButton } from './state/androidBack';
// Side effect: its popstate listener must be registered before React Router's.
import './state/webBack';
import { useSignals } from './state/signals';
import { useTheme } from './state/theme';
import { hydratePrefs } from './state/prefs';
import { hydrateServerSettings } from './state/serverSettings';
import { isPopout, onWindowMessage, sweepHandoffs } from './ui/popout';
import { showNotice, stageSend } from './state/undo';
import { useConnectivity, useOnlineStatus } from './state/connectivity';
import { SyncBar } from './components/SyncBar';
import { UndoSnackbar } from './components/UndoSnackbar';
import { AssistantPanel } from './components/AssistantPanel';
import { loadAssistantConfig } from './state/assistant';
import { Login } from './routes/Login';
import { Home } from './routes/Home';
import {
  applyNativeSystemBars,
  nativeAppUpdater,
  setNativeComposeOpener,
  setNativeMessageOpener,
} from './nativeAndroid';
import { resumeNativePush } from './api/push';
import { buildMailto } from './state/replyPrefill';
import { parseMailto } from './ui/mailLink';

// Home is the app shell's primary view and stays eager. Everything else is loaded
// on demand; Workbox still precaches the emitted chunks, so they remain available
// to an installed PWA without making first paint parse the whole application.
const Reader = lazy(() => import('./routes/Reader').then((m) => ({ default: m.Reader })));
const Compose = lazy(() => import('./routes/Compose').then((m) => ({ default: m.Compose })));
const Search = lazy(() => import('./routes/Search').then((m) => ({ default: m.Search })));
const Settings = lazy(() => import('./routes/Settings').then((m) => ({ default: m.Settings })));
const LocalArchive = lazy(() =>
  import('./routes/LocalArchive').then((m) => ({ default: m.LocalArchive })),
);
const Contacts = lazy(() => import('./routes/Contacts').then((m) => ({ default: m.Contacts })));
const ContactDetail = lazy(() =>
  import('./routes/ContactDetail').then((m) => ({ default: m.ContactDetail })),
);
const Cleanup = lazy(() => import('./routes/Cleanup').then((m) => ({ default: m.Cleanup })));
const CleanupMessages = lazy(() =>
  import('./routes/CleanupMessages').then((m) => ({ default: m.CleanupMessages })),
);
const Outbox = lazy(() => import('./routes/Outbox').then((m) => ({ default: m.Outbox })));

function LoadingShell() {
  return (
    <div className="flex h-full flex-col" aria-label="Loading maily">
      <div className="safe-top h-14 border-b border-border bg-bg" />
      <div className="flex-1 px-4 py-3">
        {[0, 1, 2, 3, 4].map((row) => (
          <div
            key={row}
            className="flex animate-pulse items-center gap-3 border-b border-border/60 py-3"
          >
            <div className="size-10 shrink-0 rounded-full bg-surface-2" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-3 w-2/5 rounded bg-surface-2" />
              <div className="h-3 w-4/5 rounded bg-surface" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function OfflineUnavailable({ signedOut = false }: { signedOut?: boolean }) {
  const unreachable = useConnectivity() === 'unreachable';
  return (
    <div className="safe-top safe-bottom flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-xl font-semibold">
        {unreachable ? 'Can’t reach the server' : 'You’re offline'}
      </h1>
      <p className="max-w-sm text-sm text-muted">
        {signedOut
          ? 'Connect once to unlock maily before using its cached mail offline.'
          : 'This section needs the server. Cached folders and downloaded messages are still available.'}
      </p>
      {!signedOut && (
        <Link
          to="/"
          className="rounded-full bg-accent px-4 py-2 text-sm font-medium text-on-accent"
        >
          Back to cached mail
        </Link>
      )}
    </div>
  );
}

/**
 * A route that needs the server. `whileUnreachable` keeps it mounted when the device is
 * online but the server is not answering — the composer, so a flaky server can never
 * throw away what is being written (its send simply fails with an error to retry).
 */
function OnlineOnly({
  children,
  whileUnreachable = false,
}: {
  children: ReactNode;
  whileUnreachable?: boolean;
}) {
  const state = useConnectivity();
  if (state === 'online' || (whileUnreachable && state === 'unreachable')) return children;
  return <OfflineUnavailable />;
}

/** The read-only strip shown while the app is running on its cached mail. */
function ConnectivityBanner() {
  const state = useConnectivity();
  if (state === 'online') return null;
  return (
    <div
      role="status"
      className="shrink-0 bg-accent-soft px-3 py-1.5 text-center text-xs font-medium text-accent"
    >
      {state === 'offline'
        ? 'Offline · cached mail is read-only'
        : 'Can’t reach the server · showing mail saved on this device'}
    </div>
  );
}

export function App() {
  const { authed, ready } = useAuth();
  const online = useOnlineStatus();

  // Claim Android's system Back for the whole app — including the login and offline
  // screens, where the only sensible Back is leaving Maily rather than reversing out
  // of the WebView into whatever page preceded it.
  useAndroidBackButton();

  // Signal handling must live above the routes so flag/new-mail updates land in
  // the cache regardless of which screen is mounted.
  const { progress } = useSignals();

  // Pull the synced prefs and the server settings once authenticated. A change made elsewhere
  // arrives as a `settings:changed` signal (state/signals.ts); re-read (throttled) when the app
  // comes back to the foreground or the socket reconnects too, since a signal sent while this
  // device was away is missed. Unconfirmed local edits win (see hydratePrefs).
  useEffect(() => {
    if (!authed) return;
    const hydrate = () => {
      void hydratePrefs();
      void hydrateServerSettings();
    };
    hydrate();
    let last = Date.now();
    const rehydrate = () => {
      if (Date.now() - last < 30_000) return;
      last = Date.now();
      hydrate();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') rehydrate();
    };
    document.addEventListener('visibilitychange', onVisible);
    const offReconnect = onSocketReconnect(rehydrate);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      offReconnect();
    };
  }, [authed]);

  // Whether the Assistant is offered (reader and drawer): the server names Termate's origin, or nothing.
  // Popouts don't host the panel; the main window does.
  useEffect(() => {
    if (!authed || isPopout()) return;
    void loadAssistantConfig();
  }, [authed]);

  // The hosted UI updates with the server; only notify when the native container
  // itself has a newer signed APK. Installation is available in Settings.
  useEffect(() => {
    if (!authed) return;
    const updater = nativeAppUpdater();
    if (!updater) return;
    const timer = setTimeout(() => {
      void updater.check(false).then(() => {
        const state = updater.getState();
        if (state.phase === 'available') {
          showNotice(`Maily ${state.release.versionName} is ready to install in Settings`);
        }
      });
    }, 2000);
    return () => clearTimeout(timer);
  }, [authed]);

  // Detached windows (reader/composer popouts) hand their undo window back here: a popout
  // that sends closes immediately, so its own "Undo send" snackbar would never be seen.
  // Only the main window listens — a popout must not re-arm what it just delegated.
  useEffect(() => {
    if (!authed || isPopout()) return;
    sweepHandoffs(); // clear prefills parked for popouts that never opened
    return onWindowMessage((message) => {
      if (message.type === 'staged-send') void stageSend(message.outboxId, message.dueAt);
      else showNotice(message.message);
    });
  }, [authed]);

  // Route a tapped new-mail notification into the running app. The Android shell asks
  // the page (window.mailyOpenMessage) before it considers reloading the WebView, so
  // taking the navigation here is what preserves app state — and, behind SSO, spares
  // the user a fresh handshake. Kept above the routes so it works from any screen.
  const navigate = useNavigate();
  useEffect(
    () =>
      setNativeMessageOpener((messageId) => {
        navigate(`/m/${messageId}`);
        return true;
      }),
    [navigate],
  );

  // Same for a `mailto:` link or shared text the shell was handed while the app is
  // running. A composer that is already open keeps its draft: replacing it would
  // discard what the user was writing, without the unsaved-work check.
  useEffect(
    () =>
      setNativeComposeOpener((mailto) => {
        if (!/^mailto:/i.test(mailto)) return false;
        if (window.location.pathname !== '/compose') {
          navigate('/compose', { state: { ...buildMailto(parseMailto(mailto)), fresh: true } });
        }
        return true;
      }),
    [navigate],
  );

  // Reconcile the Android APK's push registration with what the native shell actually
  // holds. The two live in different stores — the shell's credential in app storage, the
  // toggle's marker in the WebView's — and either can be cleared without the other
  // knowing, which would leave notifications silently off. A no-op everywhere except an
  // APK, and on the web app entirely.
  useEffect(() => {
    if (!authed) return;
    const t = setTimeout(() => void resumeNativePush(), 5000);
    return () => clearTimeout(t);
  }, [authed]);

  // Reflect the resolved theme onto <html> (drives the CSS token overrides) and
  // the PWA status-bar colour. The pre-paint script in index.html sets the initial
  // attribute; this keeps it in sync when the pref or OS preference changes.
  // Android's system bars are told separately — they are painted by the OS, which
  // otherwise follows the *device* night mode and hides the clock/battery icons
  // whenever the in-app theme disagrees with it.
  const theme = useTheme();
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'light' ? '#ffffff' : '#141518');
    void applyNativeSystemBars(theme);
  }, [theme]);

  // Hold the first paint until the auth-config probe resolves so an external-SSO
  // deployment never flashes the login screen before auto-authing.
  if (!ready) return <LoadingShell />;
  if (!authed) return online ? <Login /> : <OfflineUnavailable signedOut />;

  return (
    <div className="app-safe-shell flex h-full flex-col">
      <div className="fixed inset-x-0 top-0 z-50">
        <SyncBar progress={progress} />
      </div>
      <ConnectivityBanner />
      <div className="min-h-0 flex-1">
        <Suspense fallback={<LoadingShell />}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/m/:id" element={<Reader />} />
            <Route
              path="/compose"
              element={
                <OnlineOnly whileUnreachable>
                  <Compose />
                </OnlineOnly>
              }
            />
            <Route
              path="/search"
              element={
                <OnlineOnly>
                  <Search />
                </OnlineOnly>
              }
            />
            <Route
              path="/cleanup"
              element={
                <OnlineOnly>
                  <Cleanup />
                </OnlineOnly>
              }
            />
            <Route
              path="/cleanup/messages"
              element={
                <OnlineOnly>
                  <CleanupMessages />
                </OnlineOnly>
              }
            />
            <Route
              path="/outbox"
              element={
                <OnlineOnly>
                  <Outbox />
                </OnlineOnly>
              }
            />
            <Route path="/settings" element={<Settings />} />
            <Route path="/settings/archive" element={<LocalArchive />} />
            <Route
              path="/contacts"
              element={
                <OnlineOnly>
                  <Contacts />
                </OnlineOnly>
              }
            />
            <Route
              path="/contacts/:uid"
              element={
                <OnlineOnly>
                  <ContactDetail />
                </OnlineOnly>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </div>
      {!isPopout() && <AssistantPanel />}
      <UndoSnackbar />
    </div>
  );
}
