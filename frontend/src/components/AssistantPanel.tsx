/**
 * The assistant panel: Termate's embed page in an iframe from Termate's own origin, so the
 * terminal's login cookie, clipboard and keystrokes never pass through Maily. The two talk with
 * postMessage (Termate's embed protocol, version 2). The email goes over as context that Termate
 * saves to a file and offers to attach; it is never typed into the session unasked.
 *
 * Full screen on a phone, a panel on the right from `sm` up. Once opened, the frame stays mounted
 * while the panel is closed, so the session keeps running and reopening is instant.
 */
import { useEffect, useRef, useState } from 'react';
import { closeAssistant, useAssistant } from '../state/assistant';
import { useBackHandler } from '../state/backButton';
import type { AssistantContext } from '../ui/assistantContext';
import { AssistantIcon, CloseIcon, ListIcon, PlusIcon } from '../ui/icons';

const PROTOCOL = 2;
const SESSION_KEY = 'maily.termateSession';
const ENGINES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', shell: 'Shell' };
// How long Termate may take to say it's ready before the panel checks the SSO session.
const STALL_MS = 8000;

// The frame can't read Maily's CSS across origins; Termate wants plain sRGB hex for its own UI
// and for xterm's renderer.
const THEME_TOKENS = {
  background: '--color-bg',
  panel: '--color-surface',
  border: '--color-border',
  text: '--color-fg',
  muted: '--color-muted',
  accent: '--color-accent',
  onAccent: '--color-on-accent',
} as const;

function currentTheme(): Record<string, string> | null {
  const css = getComputedStyle(document.documentElement);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pixel = canvas.getContext('2d', { willReadFrequently: true });
  if (!pixel) return null;
  const theme: Record<string, string> = {};
  for (const [key, token] of Object.entries(THEME_TOKENS)) {
    // Painting the value normalises any CSS color syntax to sRGB bytes.
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = css.getPropertyValue(token).trim();
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data;
    theme[key] = '#' + [r, g, b].map((v) => (v ?? 0).toString(16).padStart(2, '0')).join('');
  }
  return theme;
}

/**
 * Whether Maily's own request bounces to the SSO login. The SSO cookie covers Termate too, so
 * an expired session sends the frame to the login provider, which refuses to be framed: the
 * panel then stays blank. Only a top-level navigation can sign in again.
 */
async function ssoExpired(): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/config', { redirect: 'manual', cache: 'no-store' });
    return res.type === 'opaqueredirect' || res.status === 401 || res.status === 403;
  } catch {
    // Offline, or the bounce was refused under CORS; the app's own recovery handles both.
    return false;
  }
}

export function AssistantPanel() {
  const { termateUrl, open, context } = useAssistant();
  // Load Termate only once someone asks for it, then keep it.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  useBackHandler(open, closeAssistant);
  if (!termateUrl || !mounted) return null;
  return <AssistantFrame origin={termateUrl} open={open} context={context} />;
}

function AssistantFrame({
  origin,
  open,
  context,
}: {
  origin: string;
  open: boolean;
  context: AssistantContext | null;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // Protocol state the message handler reads; refs, because it outlives any one render.
  const ready = useRef(false);
  const attached = useRef(false);
  const opening = useRef(false);
  const lastTheme = useRef('');
  // Bumped on every `ready` (Termate says it again after its own login), to resend open/context.
  const [readyCount, setReadyCount] = useState(0);
  const [summary, setSummary] = useState('');
  const [signIn, setSignIn] = useState(false);

  function post(message: Record<string, unknown>) {
    frame.current?.contentWindow?.postMessage({ ...message, termate: PROTOCOL }, origin);
  }

  function syncTheme() {
    if (!ready.current) return;
    const theme = currentTheme();
    if (!theme) return;
    const serialized = JSON.stringify(theme);
    if (serialized === lastTheme.current) return;
    lastTheme.current = serialized;
    post({ type: 'theme', theme });
  }

  function openSession() {
    if (opening.current) return;
    opening.current = true;
    post({
      type: 'open',
      profile: 'claude',
      session: localStorage.getItem(SESSION_KEY) ?? undefined,
    });
  }

  // Termate → Maily. Only the frame's own window at Termate's origin is heard.
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.termate !== PROTOCOL) return;
      if (data.type === 'ready') {
        ready.current = true;
        attached.current = false;
        opening.current = false;
        lastTheme.current = '';
        setSignIn(false);
        setReadyCount((n) => n + 1);
      } else if (data.type === 'session' && typeof data.name === 'string') {
        localStorage.setItem(SESSION_KEY, data.name);
        opening.current = false;
        attached.current = true;
        const provider = ENGINES[String(data.engine)] ?? '';
        const title =
          data.title === data.name || data.title === provider
            ? data.name
            : `${String(data.title)} (${data.name})`;
        setSummary([provider, title].filter(Boolean).join(' · '));
      } else if (data.type === 'ended' && data.name === localStorage.getItem(SESSION_KEY)) {
        localStorage.removeItem(SESSION_KEY);
        attached.current = false;
        setSummary('Session ended');
      } else if (data.type === 'error') {
        opening.current = false;
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [origin]);

  // Maily → Termate: attach a session and hand over the email whenever the panel opens with one.
  useEffect(() => {
    if (!ready.current) return;
    if (!open) {
      post({ type: 'hide' });
      return;
    }
    syncTheme();
    if (!attached.current) openSession();
    if (context) post({ type: 'context', context });
    // post/syncTheme/openSession only read refs and props.
  }, [open, context, readyCount]);

  // Follow Maily's light/dark switch and the OS preference behind "system".
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', syncTheme);
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      media.removeEventListener('change', syncTheme);
      observer.disconnect();
    };
  }, []);

  // A frame that never says ready is usually an expired SSO session (see ssoExpired).
  useEffect(() => {
    const timer = setTimeout(async () => {
      if (!ready.current && (await ssoExpired())) setSignIn(true);
    }, STALL_MS);
    return () => clearTimeout(timer);
  }, []);

  // Some Android WebViews shrink only the visual viewport when the keyboard opens; follow it so
  // the terminal's prompt stays above the keyboard.
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = panel.current;
    if (!viewport || !element) return;
    function fit() {
      if (!viewport || !element) return;
      element.style.top = `${viewport.offsetTop}px`;
      element.style.height = `${viewport.height}px`;
    }
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    fit();
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
    };
  }, []);

  useEffect(() => {
    if (open) closeButton.current?.focus({ preventScroll: true });
  }, [open]);

  const controlsDisabled = readyCount === 0;
  const headButton =
    'grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50';

  return (
    <aside
      ref={panel}
      aria-label="Assistant"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeAssistant();
        }
      }}
      className={`${open ? 'flex' : 'hidden'} safe-top safe-bottom fixed inset-x-0 top-0 z-40 h-dvh flex-col bg-surface shadow-2xl sm:left-auto sm:w-[min(640px,50vw)] sm:border-l sm:border-border`}
    >
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border pl-4 pr-2">
        <div className="grid min-w-0 flex-1">
          <span className="flex items-center gap-2 font-semibold">
            <AssistantIcon className="size-4 text-accent" />
            Assistant
          </span>
          <span
            className="truncate text-xs text-muted"
            aria-live="polite"
            title={summary || undefined}
          >
            {summary}
          </span>
        </div>
        <button
          type="button"
          className={headButton}
          title="New session"
          aria-label="New session"
          disabled={controlsDisabled}
          onClick={() => post({ type: 'new-session' })}
        >
          <PlusIcon className="size-5" />
        </button>
        <button
          type="button"
          className={headButton}
          title="Sessions"
          aria-label="Sessions"
          disabled={controlsDisabled}
          onClick={() => post({ type: 'sessions' })}
        >
          <ListIcon className="size-5" />
        </button>
        <button
          ref={closeButton}
          type="button"
          className={headButton}
          title="Close"
          aria-label="Close Assistant"
          onClick={closeAssistant}
        >
          <CloseIcon className="size-5" />
        </button>
      </div>
      {signIn && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2 text-sm"
        >
          <span className="flex-1">
            Your sign-in has expired. Sign in again to use the Assistant.
          </span>
          <button
            type="button"
            className="rounded-full bg-accent px-4 py-1.5 font-medium text-on-accent"
            // Through /api, which the service worker leaves to the network, so the gateway's
            // login runs and lands back on Maily.
            onClick={() => window.location.assign('/api/auth/relogin')}
          >
            Sign in
          </button>
        </div>
      )}
      <iframe
        ref={frame}
        title="Assistant terminal"
        src={`${origin}/embed`}
        allow="clipboard-read; clipboard-write"
        className="block min-h-0 w-full flex-1 border-0 bg-bg"
      />
    </aside>
  );
}
