/**
 * Whether the assistant panel is open and what it was opened with. Module state, so the reader
 * (which opens it) and the app shell (which hosts it) don't need a shared React parent, and the
 * Termate frame survives the reader unmounting between messages.
 */
import { useSyncExternalStore } from 'react';
import { api } from '../api/client';
import { getNativeAppInfo } from '../nativeAndroid';
import type { AssistantContext } from '../ui/assistantContext';

interface AssistantState {
  /** Termate's origin from the server's config; null until loaded or when not configured. */
  termateUrl: string | null;
  open: boolean;
  context: AssistantContext | null;
}

let state: AssistantState = { termateUrl: null, open: false, context: null };
const listeners = new Set<() => void>();
// The control that opened the panel, focused again when it closes.
let opener: HTMLElement | null = null;

function update(patch: Partial<AssistantState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAssistant(): AssistantState {
  return useSyncExternalStore(subscribe, () => state);
}

/**
 * The first APK whose WebView accepts the framed Termate login's third-party cookie
 * (MainActivity.allowFramedLogins). An older shell would leave the panel stuck on Termate's
 * login form, and the web app is served from the server, so it can be newer than the APK.
 */
const FRAMED_LOGIN_VERSION_CODE = 16;

/** Read the server's Termate origin once signed in. Without it the panel stays hidden. */
export async function loadAssistantConfig(): Promise<void> {
  try {
    const config = await api.config();
    const app = await getNativeAppInfo();
    const shellAllows = app === null || app.versionCode >= FRAMED_LOGIN_VERSION_CODE;
    update({ termateUrl: shellAllows ? (config.termateUrl ?? null) : null });
  } catch {
    // Offline or unreachable: the panel needs the network anyway, and the next sign-in retries.
  }
}

/** Open the panel, with an email to offer as context or with nothing (the drawer's entry). */
export function openAssistant(context: AssistantContext | null): void {
  if (!state.termateUrl) return;
  const active = document.activeElement;
  opener = active instanceof HTMLElement && active !== document.body ? active : null;
  update({ open: true, context });
}

export function closeAssistant(): void {
  if (!state.open) return;
  update({ open: false, context: null });
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  opener = null;
}
