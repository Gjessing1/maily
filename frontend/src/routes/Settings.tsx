import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type SVGProps,
} from 'react';
import { GUTTER, NARROW_COLUMN, SETTINGS_COLUMN } from '../ui/layout';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type {
  AccountDto,
  AccountSyncStatusDto,
  AddressbookSettingsDto,
  CalendarSettingsDto,
  DetachStatusDto,
  EnrichmentStatusDto,
  IntegrationTokenDto,
  MailRule,
  ServerConfigDto,
} from '@maily/shared';
import { api } from '../api/client';
import { useAccounts, useFolders } from '../state/data';
import { useAuth } from '../state/auth';
import { useBackHandler } from '../state/backButton';
import { disablePush, enablePush, pushState } from '../api/push';
import { cache } from '../db/cache';
import { setPref, usePrefs, type Prefs } from '../state/prefs';
import { updateServerSettings, useServerSettings } from '../state/serverSettings';
import { untrustImageDomain } from '../state/trustedImages';
import { checkForUpdate, type UpdateCheckResult } from '../pwa';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { RuleEditor } from '../components/RuleEditor';
import { AccountAvatar, accountDetail, accountName } from '../components/AccountAvatar';
import {
  ActionRow,
  DialogSelectRow,
  InfoRow,
  RowText,
  SegmentedRow,
  SettingsGroup,
  Switch,
  TONAL_BUTTON,
  ToggleRow,
  type Choice,
  type DialogChoice,
} from '../components/SettingsControls';
import { describeActions, ruleErrorMessage } from '../state/rules';
import { showNotice } from '../state/undo';
import {
  BackIcon,
  BellIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  DatabaseIcon,
  FilterIcon,
  FolderIcon,
  InfoIcon,
  ListIcon,
  LockIcon,
  MailIcon,
  MailOpenIcon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  TagIcon,
  TrashIcon,
  UsersIcon,
} from '../ui/icons';
import { formatDateAs, humanBytes } from '../ui/format';
import { useMediaQuery } from '../ui/useMediaQuery';
import { SETTINGS_SECTIONS, settingsSection, type SettingsSectionId } from '../ui/settingsSections';
import {
  configureNativeServer,
  getNativeAppInfo,
  isNativeAndroid,
  nativeAppUpdater,
} from '../nativeAndroid';
import { describeUpdate, isBusy, type AppUpdater, type UpdateState } from '../app-updater';

/** Human-friendly retention window, e.g. 365 → "1 year", 30 → "30 days". */
function windowLabel(days: number): string {
  if (days <= 0) return 'All mail';
  if (days % 365 === 0) {
    const y = days / 365;
    return `${y} year${y > 1 ? 's' : ''}`;
  }
  return `${days} day${days > 1 ? 's' : ''}`;
}

/** iOS (iPhone/iPad) running in a browser tab — Apple blocks programmatic PWA
 * install, and Web Push needs the app on the Home Screen first (ARCHITECTURE §10). */
function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // iPadOS 13+ reports as MacIntel; the touch-point count disambiguates it from a Mac.
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/** Already launched from the Home Screen (installed PWA) — no install hint needed. */
function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** Compact "x min ago" for the last-sync line. */
function timeAgo(ms: number | null): string {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** Short relative "12s" from an epoch-ms start (the current item's elapsed time). */
function elapsed(sinceMs: number): string {
  const s = Math.max(0, Math.round((Date.now() - sinceMs) / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

const ICON = 'size-5';

/* ------------------------------------------------------- pref-bound rows */

/** Keys of Prefs whose value is a boolean — the only ones PrefToggle can drive. */
type BooleanPrefKey = {
  [K in keyof Prefs]: Prefs[K] extends boolean ? K : never;
}[keyof Prefs];

function PrefToggle({
  label,
  hint,
  prefKey,
}: {
  label: string;
  hint?: string;
  prefKey: BooleanPrefKey;
}) {
  const value = usePrefs()[prefKey];
  return (
    <ToggleRow label={label} hint={hint} checked={value} onChange={(v) => setPref(prefKey, v)} />
  );
}

function PrefSegmented<K extends keyof Prefs>({
  label,
  hint,
  prefKey,
  options,
}: {
  label: string;
  hint?: string;
  prefKey: K;
  options: readonly Choice<Prefs[K]>[];
}) {
  const value = usePrefs()[prefKey];
  return (
    <SegmentedRow
      label={label}
      hint={hint}
      value={value}
      options={options}
      onSelect={(v) => setPref(prefKey, v)}
    />
  );
}

function PrefDialogSelect<K extends keyof Prefs>({
  label,
  prefKey,
  options,
}: {
  label: string;
  prefKey: K;
  options: readonly DialogChoice<Prefs[K]>[];
}) {
  const value = usePrefs()[prefKey];
  return (
    <DialogSelectRow
      label={label}
      value={value}
      options={options}
      onSelect={(v) => setPref(prefKey, v)}
    />
  );
}

const SWIPE_OPTIONS: Choice<Prefs['swipeRight']>[] = [
  { value: 'read', label: 'Toggle read' },
  { value: 'delete', label: 'Delete' },
  { value: 'none', label: 'Off' },
];

/* ------------------------------------------------------------- accounts */

/** One account's custom labels/folders with a show/hide switch. Hidden labels drop
 * out of the folder menu but are never deleted server-side. */
function AccountLabels({ account, showHeading }: { account: AccountDto; showHeading: boolean }) {
  const folders = useFolders(account.id);
  const hidden = usePrefs().hiddenFolderIds;
  const labels = (folders ?? []).filter((f) => f.role === 'custom');
  if (!labels.length) return null;

  const setHidden = (id: string, hide: boolean) =>
    setPref('hiddenFolderIds', hide ? [...hidden, id] : hidden.filter((x) => x !== id));
  // Gmail organises by labels, IMAP by folders — the icon says which you are toggling.
  const Icon = account.provider === 'gmail' ? TagIcon : FolderIcon;

  return (
    <div className="pb-1">
      {showHeading && (
        <p className="px-4 pb-0.5 pt-2 text-[13px] text-muted">{accountName(account)}</p>
      )}
      {labels.map((f) => {
        const shown = !hidden.includes(f.id);
        return (
          <ToggleRow
            key={f.id}
            icon={<Icon className={ICON} />}
            label={<span className="block truncate capitalize">{f.name}</span>}
            checked={shown}
            onChange={(next) => setHidden(f.id, !next)}
          />
        );
      })}
    </div>
  );
}

/** Which mailboxes exist, and which of their labels reach the folder menu. */
function AccountsSection({ accounts }: { accounts: AccountDto[] | undefined }) {
  const many = (accounts?.length ?? 0) > 1;
  return (
    <>
      <SettingsGroup title="Accounts">
        {accounts?.map((a) => (
          <div key={a.id} className="flex items-center gap-4 px-4 py-2.5">
            <AccountAvatar account={a} />
            <RowText label={accountName(a)} hint={accountDetail(a)} />
          </div>
        ))}
        {!accounts?.length && (
          <p className="px-4 py-2.5 text-sm text-muted">No accounts configured.</p>
        )}
      </SettingsGroup>

      <SettingsGroup title="Folder menu">
        <PrefToggle
          label="Collapse accounts by default"
          hint="Start with each account’s folders folded away. Inboxes stay visible."
          prefKey="collapseAccountsByDefault"
        />
      </SettingsGroup>

      <SettingsGroup
        title="Labels and folders"
        note="Turned-off labels are only hidden from the folder menu. Nothing is deleted — the label and its mail stay at your provider."
      >
        {accounts?.map((a) => (
          <AccountLabels key={a.id} account={a} showHeading={many} />
        ))}
      </SettingsGroup>
    </>
  );
}

/* ----------------------------------------------------------- appearance */

/** Miniature of a layout: the message list, and where the reading pane sits. */
function PaneDiagram({ mode }: { mode: Prefs['readingPane'] }) {
  const list = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-hidden p-1.5">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-1">
          <span className="size-1.5 shrink-0 rounded-full bg-muted/60" />
          <span className="h-1 flex-1 rounded-full bg-muted/35" />
        </div>
      ))}
    </div>
  );
  const pane = (
    <div
      className={`flex min-h-0 min-w-0 flex-col gap-1 overflow-hidden bg-surface-3/70 p-1.5 ${
        mode === 'right' ? 'flex-[1.4]' : 'flex-1'
      }`}
    >
      <span className="h-1 w-2/3 rounded-full bg-muted/60" />
      <span className="h-1 w-full rounded-full bg-muted/30" />
      <span className="h-1 w-5/6 rounded-full bg-muted/30" />
    </div>
  );
  return (
    <div
      className={`flex aspect-[4/3] overflow-hidden rounded-lg border border-border bg-bg ${
        mode === 'below' ? 'flex-col' : 'flex-row'
      }`}
      aria-hidden="true"
    >
      {list}
      {mode !== 'none' && (
        <>
          <span className={mode === 'right' ? 'w-px bg-border' : 'h-px bg-border'} />
          {pane}
        </>
      )}
    </div>
  );
}

/** Reading-pane picker: a visual preview per layout instead of a text label alone. */
function ReadingPanePicker() {
  const { readingPane } = usePrefs();
  const options: { value: Prefs['readingPane']; label: string }[] = [
    { value: 'none', label: 'No split' },
    { value: 'right', label: 'Right' },
    { value: 'below', label: 'Below' },
  ];
  return (
    <div role="radiogroup" aria-label="Reading pane" className="grid grid-cols-3 gap-3 px-4 py-2">
      {options.map((o) => {
        const selected = readingPane === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => setPref('readingPane', o.value)}
            className={`rounded-2xl p-2 text-center transition-colors ${
              selected ? 'bg-tonal ring-2 ring-accent' : 'bg-surface active:bg-surface-2'
            }`}
          >
            <PaneDiagram mode={o.value} />
            <span
              className={`mt-1.5 block text-sm ${selected ? 'font-medium text-on-tonal' : 'text-muted'}`}
            >
              {o.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Theme, where a message opens on a big screen, and how dates read. */
function AppearanceSection() {
  const { readingPane } = usePrefs();
  const today = new Date();
  return (
    <>
      <SettingsGroup title="Display">
        <PrefSegmented
          label="Theme"
          hint="System follows your device’s light or dark setting."
          prefKey="theme"
          options={[
            { value: 'system', label: 'System' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
        <PrefDialogSelect
          label="Date format"
          prefKey="dateFormat"
          options={[
            { value: 'system', label: 'System default', detail: formatDateAs(today, 'system') },
            { value: 'dmy', label: 'DD.MM.YYYY', detail: formatDateAs(today, 'dmy') },
            { value: 'mdy', label: 'MM/DD/YYYY', detail: formatDateAs(today, 'mdy') },
            { value: 'ymd', label: 'YYYY-MM-DD', detail: formatDateAs(today, 'ymd') },
          ]}
        />
      </SettingsGroup>

      <SettingsGroup
        title="Reading pane"
        note="Where a message opens on larger screens. On phones it always opens full screen."
      >
        <ReadingPanePicker />
        {readingPane !== 'none' && (
          <PrefDialogSelect
            label="Minimum split width"
            prefKey="readingPaneMinWidth"
            options={[
              { value: 768, label: 'Compact (768 px)', detail: 'Tablets and narrow windows' },
              { value: 1024, label: 'Standard (1024 px)', detail: 'Most laptop windows' },
              { value: 1280, label: 'Wide (1280 px)', detail: 'Only large windows' },
            ]}
          />
        )}
      </SettingsGroup>
    </>
  );
}

/* ---------------------------------------------------------- list, reading */

/** How the message list orders, pages and answers a swipe. */
function ListSection() {
  return (
    <>
      <SettingsGroup title="Ordering">
        <PrefToggle
          label="Unread at top"
          hint="Show unread messages above read ones."
          prefKey="unreadAtTop"
        />
        <PrefSegmented
          label="Messages per page"
          hint="How many load before fetching more."
          prefKey="pageSize"
          options={[
            { value: 50, label: '50' },
            { value: 100, label: '100' },
            { value: 200, label: '200' },
          ]}
        />
      </SettingsGroup>

      <SettingsGroup title="Swipe actions">
        <PrefSegmented label="Swipe right" prefKey="swipeRight" options={SWIPE_OPTIONS} />
        <PrefSegmented label="Swipe left" prefKey="swipeLeft" options={SWIPE_OPTIONS} />
      </SettingsGroup>
    </>
  );
}

/** Conversation grouping and when a message counts as read. */
function ReadingSection() {
  const { conversationView } = usePrefs();
  return (
    <>
      <SettingsGroup title="Conversations">
        <PrefToggle
          label="Conversation view"
          hint="Group a message and its replies, in lists and the reader."
          prefKey="conversationView"
        />
        {conversationView && (
          <PrefToggle
            label="Newest message on top"
            hint="Otherwise conversations read oldest first."
            prefKey="newestMessageFirst"
          />
        )}
      </SettingsGroup>

      <SettingsGroup title="Marking read">
        <PrefSegmented
          label="Mark as read when opened"
          prefKey="markReadSeconds"
          options={[
            { value: -1, label: 'Never' },
            { value: 0, label: 'Instant' },
            { value: 2, label: '2 s' },
            { value: 5, label: '5 s' },
            { value: 10, label: '10 s' },
          ]}
        />
      </SettingsGroup>
    </>
  );
}

/* ------------------------------------------------------------ composing */

/** Undo-send window, which account a fresh compose uses, and the signature. */
function ComposingSection({ accounts }: { accounts: AccountDto[] | undefined }) {
  const { signature } = usePrefs();
  const { undoSendSeconds } = useServerSettings();
  return (
    <>
      <SettingsGroup title="Sending">
        <SegmentedRow
          label="Undo send"
          hint="Sending waits this long so you can cancel. It completes on the server even if you close Maily."
          value={undoSendSeconds}
          onSelect={(seconds) => void updateServerSettings({ undoSendSeconds: seconds })}
          options={[
            { value: 0, label: 'Off' },
            { value: 5, label: '5 s' },
            { value: 10, label: '10 s' },
            { value: 20, label: '20 s' },
            { value: 30, label: '30 s' },
          ]}
        />
        {(accounts?.length ?? 0) > 1 && (
          <PrefDialogSelect
            label="Default account"
            prefKey="defaultComposeAccountId"
            options={[
              {
                value: '',
                label: 'Automatic',
                detail: 'Replies keep the account their mail arrived on',
              },
              ...(accounts ?? []).map((a) => ({
                value: a.id,
                label: accountName(a),
                detail: accountDetail(a),
              })),
            ]}
          />
        )}
      </SettingsGroup>

      <SettingsGroup title="Signature">
        <PrefToggle
          label="Add signature"
          hint="Appended to the end of new messages."
          prefKey="signatureEnabled"
        />
        <div className="px-4 pb-2 pt-1">
          <textarea
            value={signature}
            onChange={(e) => setPref('signature', e.target.value)}
            rows={4}
            aria-label="Signature"
            placeholder={'Your name\nSent from Maily'}
            className="w-full resize-none rounded-xl border border-border bg-surface px-3 py-2.5 text-[15px] leading-6 outline-none placeholder:text-faint focus:border-accent"
          />
        </div>
      </SettingsGroup>
    </>
  );
}

/* ---------------------------------------------------------------- rules */

/**
 * Mail rules: every per-sender / per-domain rule with what it does and how often it has fired,
 * an enable switch, and the add/edit sheet (which also deletes). Server-side state, so the list
 * is fetched when the section opens rather than kept in prefs.
 */
function RulesSection({ accounts }: { accounts: AccountDto[] | undefined }) {
  const [rules, setRules] = useState<MailRule[] | null>(null);
  const [failed, setFailed] = useState(false);
  // undefined = closed, null = new rule.
  const [editing, setEditing] = useState<MailRule | null | undefined>(undefined);

  const load = () =>
    api.rules
      .list()
      .then((r) => {
        setRules(r);
        setFailed(false);
      })
      .catch(() => setFailed(true));

  useEffect(() => {
    void load();
  }, []);

  // Optimistic; the server's copy replaces it, and a refusal puts the old one back.
  const setEnabled = async (rule: MailRule, enabled: boolean) => {
    const patch = (next: MailRule) =>
      setRules((list) => list?.map((r) => (r.id === next.id ? next : r)) ?? list);
    patch({ ...rule, enabled });
    try {
      patch(await api.rules.setEnabled(rule.id, enabled));
    } catch (e) {
      patch(rule);
      showNotice(ruleErrorMessage(e) || 'Couldn’t update the rule');
    }
  };

  const nameOf = (id: string) => {
    const a = accounts?.find((x) => x.id === id);
    return a ? accountName(a) : 'one account';
  };

  return (
    <>
      <SettingsGroup note="Rules act on new mail as it reaches your inbox, on every device. When rules disagree, an address rule wins over a domain rule. You can also block a sender from a message’s ⋯ menu.">
        {rules === null ? (
          <p className="px-4 py-2.5 text-sm text-muted">
            {failed ? 'Couldn’t load your rules.' : 'Loading…'}
          </p>
        ) : rules.length === 0 ? (
          <p className="px-4 py-2.5 text-sm text-muted">No rules yet.</p>
        ) : (
          <ul>
            {rules.map((r) => (
              <li key={r.id} className="flex items-center gap-3 pr-4">
                <button
                  onClick={() => setEditing(r)}
                  className={`min-w-0 flex-1 py-2.5 pl-4 text-left active:bg-surface-2 ${r.enabled ? '' : 'opacity-50'}`}
                >
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate text-base leading-6">{r.matchValue}</span>
                    {r.matchKind === 'domain' && (
                      <span className="shrink-0 text-[13px] text-muted">domain</span>
                    )}
                  </span>
                  <span className="block truncate text-sm leading-5 text-muted">
                    {describeActions(r)}
                    {r.accountId && ` · ${nameOf(r.accountId)}`}
                  </span>
                  <span className="block text-[13px] leading-5 text-faint tabular-nums">
                    {r.hits > 0
                      ? `${r.hits.toLocaleString()} message${r.hits === 1 ? '' : 's'} · last ${timeAgo(r.lastHitAt)}`
                      : 'Hasn’t matched anything yet'}
                  </span>
                </button>
                <button
                  onClick={() => void setEnabled(r, !r.enabled)}
                  role="switch"
                  aria-checked={r.enabled}
                  aria-label={`${r.enabled ? 'Turn off' : 'Turn on'} rule for ${r.matchValue}`}
                  className="flex shrink-0 py-3"
                >
                  <Switch on={r.enabled} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <ActionRow
          label="Add rule"
          tone="accent"
          icon={<PlusIcon className={ICON} />}
          onClick={() => setEditing(null)}
        />
      </SettingsGroup>

      {editing !== undefined && (
        <RuleEditor
          rule={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => void load()}
          onDeleted={(id) => setRules((list) => list?.filter((r) => r.id !== id) ?? list)}
        />
      )}
    </>
  );
}

/* ------------------------------------------------- contacts & calendars */

/**
 * Address books discovered on the CardDAV server: which are synced (switch per book) and
 * where new contacts go (the default, picked in a dialog among the active books). Stored
 * server-side, so this manages its own state rather than the client-owned prefs; saving
 * re-syncs the contacts cache.
 */
function AddressBooks() {
  const [state, setState] = useState<AddressbookSettingsDto | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .addressbooks()
      .then((s) => alive && setState(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (!state) return <p className="px-4 py-2.5 text-sm text-muted">Loading…</p>;
  if (state.books.length === 0) {
    return (
      <p className="px-4 py-2.5 text-sm text-muted">
        No address books found. Configure CardDAV on the server to manage contacts.
      </p>
    );
  }

  // Persist + re-sync; optimistic, reverting on failure.
  const apply = async (active: string[], def: string | null) => {
    const prev = state;
    setBusy(true);
    setState({ ...state, active, default: def });
    try {
      setState(await api.setAddressbooks(active, def));
    } catch {
      setState(prev);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (href: string) => {
    const active = state.active.includes(href)
      ? state.active.filter((h) => h !== href)
      : [...state.active, href];
    const def =
      state.default && active.includes(state.default) ? state.default : (active[0] ?? null);
    void apply(active, def);
  };

  const activeBooks = state.books.filter((b) => state.active.includes(b.href));

  return (
    <>
      {state.books.map((b) => (
        <ToggleRow
          key={b.href}
          icon={<UsersIcon className={ICON} />}
          label={<span className="block truncate">{b.displayName}</span>}
          checked={state.active.includes(b.href)}
          disabled={busy}
          onChange={() => toggle(b.href)}
        />
      ))}
      {activeBooks.length > 1 && (
        <DialogSelectRow
          label="Default address book"
          value={state.default ?? ''}
          options={activeBooks.map((b) => ({ value: b.href, label: b.displayName }))}
          onSelect={(href) => void apply(state.active, href)}
        />
      )}
    </>
  );
}

/**
 * Calendars discovered on the CalDAV server, and the default one — where the reader's
 * "Add to calendar" puts new events unless another is picked in the form. Stored
 * server-side, so this manages its own state rather than the client-owned prefs.
 */
function Calendars() {
  const [state, setState] = useState<CalendarSettingsDto | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .calendars()
      .then((s) => alive && setState(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Rediscover on the server — calendars added or restored in Radicale since the
  // last discovery only show up after this (or once the server's cached list ages out).
  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      setState(await api.calendars(true));
    } catch (e) {
      setError((e as Error).message || 'Couldn’t refresh the calendar list.');
    } finally {
      setRefreshing(false);
    }
  };

  // Persist the default; optimistic, reverting on failure. A failed write is shown
  // rather than swallowed: silently snapping back leaves the user believing they set
  // a default while every new event keeps landing in the fallback calendar.
  const setDefault = async (href: string) => {
    if (!state) return;
    const prev = state;
    setError(null);
    setState({ ...state, default: href });
    try {
      setState(await api.setDefaultCalendar(href));
    } catch (e) {
      setState(prev);
      setError((e as Error).message || 'Couldn’t save the default calendar.');
    }
  };

  if (!state) return <p className="px-4 py-2.5 text-sm text-muted">Loading…</p>;

  return (
    <>
      {state.calendars.length === 0 ? (
        <p className="px-4 py-2.5 text-sm text-muted">
          No calendars found. Configure CalDAV on the server to add events from mail.
        </p>
      ) : (
        <DialogSelectRow
          label="Default calendar"
          value={state.default ?? ''}
          options={state.calendars.map((c) => ({ value: c.href, label: c.displayName }))}
          onSelect={(href) => void setDefault(href)}
        />
      )}
      <ActionRow
        label={refreshing ? 'Refreshing…' : 'Refresh calendar list'}
        tone="accent"
        icon={<RefreshIcon className={ICON} />}
        disabled={refreshing}
        onClick={() => void refresh()}
      />
      {error && <p className="px-4 pb-2 text-sm text-danger">{error}</p>}
    </>
  );
}

/** CardDAV books to sync, and the CalDAV calendar new events land in. */
function ContactsSection() {
  return (
    <>
      <SettingsGroup
        title="Address books"
        note="Turned-on books sync and appear in the recipient picker. New contacts are saved to the default book."
      >
        <AddressBooks />
      </SettingsGroup>

      <SettingsGroup
        title="Calendars"
        note="“Add to calendar” in the reader saves to the default calendar unless you pick another in the form."
      >
        <Calendars />
      </SettingsGroup>
    </>
  );
}

/* ---------------------------------------------------------- notifications */

/**
 * Background-notification opt-in. One switch, two transports underneath: Web Push on
 * the browser/PWA, and in the Android APK a background check the app runs itself (whose
 * WebView has no Push API — see api/push.ts). The iOS install prerequisite only applies
 * to the Web Push path.
 *
 * The APK's transport is worth one line of explanation, because it is the one thing
 * about it that is visible: mail is checked every few minutes rather than the instant
 * it arrives. Saying so beats leaving a delay to be read as "notifications are broken".
 */
function NotificationsSection() {
  const [state, setState] = useState(pushState());
  const [busy, setBusy] = useState(false);
  // Why an enable attempt didn't take (permission declined, server not configured…).
  // Cleared on the next attempt, so it never outlives the situation it describes.
  const [failure, setFailure] = useState<string | null>(null);
  // Manual "Add to Home Screen" guidance on iOS Safari (not yet installed): Apple
  // blocks programmatic install prompts and Web Push needs the installed PWA.
  const showIosInstall = isIos() && !isStandalone() && !isNativeAndroid();

  async function toggleNotifications() {
    setBusy(true);
    setFailure(null);
    try {
      if (state === 'granted') {
        await disablePush();
        // Permission itself can't be revoked programmatically; reflect unsubscribe.
        setState(pushState());
      } else {
        const result = await enablePush();
        setState(result.ok ? 'granted' : pushState());
        if (!result.ok && result.reason) setFailure(result.reason);
      }
    } finally {
      setBusy(false);
    }
  }

  const note =
    failure ??
    (state === 'granted' && isNativeAndroid()
      ? 'Maily checks for new mail every few minutes in the background, more often while the screen is on. Nothing runs in between, so there is no permanent notification in your shade.'
      : undefined);

  return (
    <SettingsGroup note={note}>
      {showIosInstall ? (
        <InfoRow
          icon={<BellIcon className={`${ICON} shrink-0 text-muted`} />}
          label="Install Maily on your Home Screen"
          hint="Notifications on iPhone and iPad need the installed app. In Safari, tap Share, then “Add to Home Screen”, open Maily from the new icon and turn notifications on here."
        />
      ) : state === 'unsupported' ? (
        <p className="px-4 py-2.5 text-sm text-muted">
          Background notifications aren’t supported in this browser.
        </p>
      ) : (
        <ToggleRow
          label="Background notifications"
          hint={
            state === 'denied'
              ? 'Blocked in your browser settings'
              : 'Get an alert when new mail arrives, even when Maily is closed.'
          }
          checked={state === 'granted'}
          disabled={busy || state === 'denied'}
          onChange={() => void toggleNotifications()}
        />
      )}
    </SettingsGroup>
  );
}

/* ---------------------------------------------------- privacy & security */

/** Removable chips for sender domains whose remote images load automatically.
 * Only rendered when the list is non-empty; entries are added from the reader's
 * "Always trust …" action on the blocked-images bar. */
function TrustedImageDomains() {
  const domains = usePrefs().trustedImageDomains;
  if (domains.length === 0) return null;
  return (
    <div className="px-4 py-2.5">
      <RowText label="Trusted image senders" hint="Images from these domains always load." />
      <div className="mt-2 flex flex-wrap gap-2">
        {domains.map((d) => (
          <button
            key={d}
            onClick={() => untrustImageDomain(d)}
            className="flex h-8 items-center gap-1.5 rounded-lg border border-surface-3 pl-3 pr-2 text-sm text-fg active:bg-surface-2"
            aria-label={`Stop trusting ${d}`}
          >
            <span className="truncate">{d}</span>
            <CloseIcon className="size-4 shrink-0 text-muted" />
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Tokens another app's agent uses to read and send mail on your behalf (a Termate
 * session). Server-side and login-only: a token can never list, mint or revoke tokens.
 * The secret is shown once, right after it's created.
 */
function AssistantAccess() {
  const prefs = usePrefs();
  const [tokens, setTokens] = useState<IntegrationTokenDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [fresh, setFresh] = useState<{ label: string; token: string } | null>(null);
  const [revoking, setRevoking] = useState<IntegrationTokenDto | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.integrations
      .list()
      .then((list) => {
        setTokens(list);
        setFailed(false);
      })
      .catch(() => setFailed(true));

  useEffect(() => {
    void load();
  }, []);

  const create = async () => {
    setBusy(true);
    try {
      const created = await api.integrations.create('Termate');
      setFresh({ label: created.label, token: created.token });
      await load();
    } catch {
      showNotice('Couldn’t create a token');
    } finally {
      setBusy(false);
    }
  };

  const copy = (token: string) => {
    void navigator.clipboard
      ?.writeText(token)
      .then(() => showNotice('Token copied'))
      .catch(() => showNotice('Couldn’t copy. Select the token instead.'));
  };

  const revoke = async (t: IntegrationTokenDto) => {
    setRevoking(null);
    try {
      await api.integrations.revoke(t.id);
      setTokens((list) => list?.filter((x) => x.id !== t.id) ?? list);
    } catch {
      showNotice('Couldn’t revoke the token');
    }
  };

  return (
    <>
      <SettingsGroup
        title="Assistant access"
        note="A token lets an assistant session in Termate search, read and send your mail. Sends wait in the outbox for the undo window like your own. It can’t delete mail, change settings or manage tokens. Revoke it here to cut access at once."
      >
        {tokens === null ? (
          <p className="px-4 py-2.5 text-sm text-muted">
            {failed ? 'Couldn’t load tokens.' : 'Loading…'}
          </p>
        ) : tokens.length === 0 ? (
          <p className="px-4 py-2.5 text-sm text-muted">No tokens.</p>
        ) : (
          <ul>
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 pr-2">
                <div className="min-w-0 flex-1 py-2.5 pl-4">
                  <RowText
                    label={<span className="block truncate">{t.label}</span>}
                    hint={`Created ${formatDateAs(new Date(t.createdAt), prefs.dateFormat)} · ${
                      t.lastUsedAt ? `used ${timeAgo(t.lastUsedAt)}` : 'never used'
                    }`}
                  />
                </div>
                <button
                  onClick={() => setRevoking(t)}
                  className="rounded-full p-2.5 text-muted active:bg-surface-2"
                  aria-label={`Revoke ${t.label}`}
                >
                  <TrashIcon className={ICON} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {fresh && (
          <div className="mx-4 my-2 rounded-xl bg-surface-2 p-3">
            <p className="text-sm text-fg">
              Copy this token into Termate’s <code>MAILY_TOKEN</code> now. It won’t be shown again.
            </p>
            <code className="mt-2 block select-all break-all rounded-lg bg-bg px-2 py-1.5 text-[13px]">
              {fresh.token}
            </code>
            <div className="mt-2 flex gap-2">
              <button
                className={`${TONAL_BUTTON} flex items-center gap-1.5`}
                onClick={() => copy(fresh.token)}
              >
                <CopyIcon className="size-4" /> Copy
              </button>
              <button className={TONAL_BUTTON} onClick={() => setFresh(null)}>
                Done
              </button>
            </div>
          </div>
        )}
        <ActionRow
          label="Create token"
          tone="accent"
          disabled={busy}
          icon={<PlusIcon className={ICON} />}
          onClick={() => void create()}
        />
      </SettingsGroup>

      <ConfirmDialog
        open={revoking !== null}
        title="Revoke token?"
        message={`“${revoking?.label ?? ''}” stops working at once. Sessions using it can no longer read or send mail.`}
        confirmLabel="Revoke"
        danger
        onConfirm={() => revoking && void revoke(revoking)}
        onCancel={() => setRevoking(null)}
      />
    </>
  );
}

/** Remote images and locking the app. */
function PrivacySection() {
  const { logout } = useAuth();
  return (
    <>
      <SettingsGroup title="Remote images">
        <PrefToggle
          label="Block remote images"
          hint="Stops tracking pixels until you tap “Show images” on a message."
          prefKey="blockRemoteImages"
        />
        <TrustedImageDomains />
      </SettingsGroup>

      <SettingsGroup
        title="App lock"
        note="Your mail, settings and local archive stay on the Maily server. Unlock again with the master password."
      >
        <ActionRow
          label="Lock app"
          hint="Sign out on this device"
          icon={<LockIcon className={ICON} />}
          onClick={logout}
        />
      </SettingsGroup>

      <AssistantAccess />
    </>
  );
}

/* ---------------------------------------------------- sync & enrichment */

/** Small coloured status dot + label. */
function StatusDot({ tone, label }: { tone: 'ok' | 'warn' | 'busy' | 'off'; label: string }) {
  const dot = {
    ok: 'bg-green-500',
    warn: 'bg-amber-500',
    busy: 'bg-accent animate-pulse',
    off: 'bg-faint',
  }[tone];
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-sm text-muted">
      <span className={`size-2 rounded-full ${dot}`} />
      {label}
    </span>
  );
}

/**
 * Enrichment progress. Surfaces the LLM (Ollama) backlog — the slow part the user
 * watches catch up — with a progress bar, processed/failed counts, and the live
 * "currently working on" line. Falls back to the deterministic overall count when the
 * LLM enricher isn't configured.
 */
function EnrichmentGroup({ status }: { status: EnrichmentStatusDto | null }) {
  if (status === null) {
    return (
      <SettingsGroup title="Enrichment">
        <p className="px-4 py-2.5 text-sm text-muted">Loading…</p>
      </SettingsGroup>
    );
  }

  // The LLM slice is the headline when configured; otherwise show the deterministic total.
  const slice = status.llmEnabled ? status.llm : status.overall;
  const remaining = slice.pending + slice.failed;
  const pct = slice.total > 0 ? Math.round((slice.done / slice.total) * 100) : 100;
  const cur = status.current;
  // Deterministic-only slice = overall minus the LLM slice, so the secondary line counts the
  // instant enrichers on their own and the big number can't be read as AI-summary progress.
  const instantDone = status.overall.done - status.llm.done;
  const instantTotal = status.overall.total - status.llm.total;
  const instantRemaining =
    status.overall.pending + status.overall.failed - status.llm.pending - status.llm.failed;

  return (
    <SettingsGroup
      title="Enrichment"
      note="New mail is enriched on arrival. Older mail catches up gradually in the background so it never slows the server."
    >
      <div className="px-4 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-base">
            {status.llmEnabled ? 'AI summaries and categories' : 'Deterministic enrichers'}
          </span>
          <StatusDot
            tone={cur ? 'busy' : remaining > 0 ? 'warn' : 'ok'}
            label={
              cur
                ? 'Working'
                : remaining > 0
                  ? `${remaining.toLocaleString()} queued`
                  : 'Up to date'
            }
          />
        </div>

        <p className="text-sm text-muted">
          {status.llmEnabled
            ? status.model
              ? `Local model · ${status.model}`
              : 'Local model'
            : 'AI enrichment is off — set OLLAMA_URL on the server to enable summaries.'}
        </p>

        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3">
          <div
            className="h-full rounded-full bg-accent transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
        <p className="mt-1.5 text-sm text-muted tabular-nums">
          <span className="font-medium text-fg">{slice.done.toLocaleString()}</span> of{' '}
          {slice.total.toLocaleString()} processed
          {remaining > 0 && ` · ${remaining.toLocaleString()} to go`}
          {slice.dead > 0 && ` · ${slice.dead.toLocaleString()} failed`}
        </p>

        {cur && (
          <p className="mt-1 truncate text-sm text-muted">
            Now: <span className="text-fg">{cur.subject || '(no subject)'}</span>{' '}
            <span className="text-faint">· {elapsed(cur.since)}</span>
          </p>
        )}

        {/* The instant deterministic pipeline (facts/invoice/package/…), labelled so its
            large count is never mistaken for AI-summary progress. */}
        {status.llmEnabled && (
          <p className="mt-1 text-sm text-muted tabular-nums">
            Instant enrichers (no AI): {instantDone.toLocaleString()} of{' '}
            {instantTotal.toLocaleString()}
            {instantRemaining > 0
              ? ` · ${instantRemaining.toLocaleString()} queued`
              : ' · queue clear'}
          </p>
        )}
      </div>
    </SettingsGroup>
  );
}

/**
 * Per-account IMAP state and the enrichment queue. Both drift as the worker processes
 * mail, so this polls — but only while the section is open.
 */
function SyncSection({ accounts }: { accounts: AccountDto[] | undefined }) {
  const [sync, setSync] = useState<AccountSyncStatusDto[] | null>(null);
  const [enrich, setEnrich] = useState<EnrichmentStatusDto | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => {
      api
        .syncStatus()
        .then((s) => alive && setSync(s))
        .catch(() => undefined);
      api
        .enrichmentStatus()
        .then((e) => alive && setEnrich(e))
        .catch(() => undefined);
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  return (
    <>
      <SettingsGroup
        title="Mail sync"
        note="Counts are messages the Maily server holds per folder; sizes are what it stores on its own disk. Neither is your provider’s mailbox size, nor what is cached on this device."
      >
        {sync === null ? (
          <p className="px-4 py-2.5 text-sm text-muted">Loading…</p>
        ) : sync.length === 0 ? (
          <p className="px-4 py-2.5 text-sm text-muted">No active sync engines.</p>
        ) : (
          sync.map((acc) => {
            // "Syncing" until every folder has completed its first pass; once all are
            // synced and the IDLE link is up, the account is caught up. Offline trumps both.
            const syncing = acc.folders.some((f) => !f.synced);
            const account = accounts?.find((a) => a.id === acc.accountId);
            return (
              <div key={acc.accountId} className="px-4 py-2.5">
                <div className="flex items-center gap-4">
                  {account && <AccountAvatar account={account} size={36} />}
                  <RowText
                    label={
                      <span className="block truncate">
                        {account ? accountName(account) : acc.email}
                      </span>
                    }
                    hint={`${acc.connected && !syncing ? 'Synced' : 'Last sync'} ${timeAgo(acc.lastSyncAt)} · ${humanBytes(acc.contentBytes)} on server`}
                  />
                  <StatusDot
                    tone={!acc.connected ? 'off' : syncing ? 'warn' : 'ok'}
                    label={!acc.connected ? 'Offline' : syncing ? 'Syncing' : 'Up to date'}
                  />
                </div>
                <ul className={`mt-1.5 space-y-0.5 ${account ? 'pl-[52px]' : ''}`}>
                  {acc.folders
                    .filter((f) => f.cached > 0 || f.synced)
                    .map((f) => (
                      <li
                        key={f.id}
                        className="flex items-center justify-between gap-2 text-[13px] text-muted"
                      >
                        <span className="min-w-0 truncate capitalize">{f.name}</span>
                        <span className="shrink-0 tabular-nums text-faint">
                          {f.cached.toLocaleString()}
                          {!f.synced && ' · syncing'}
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
            );
          })
        )}
      </SettingsGroup>

      <EnrichmentGroup status={enrich} />
    </>
  );
}

/* ---------------------------------------------------------------- storage */

/**
 * Three different stores, kept visibly apart: the cache on this device, what the Maily
 * server keeps, and the local archive (mail removed from the provider). The archive
 * operation itself lives on its own screen (routes/LocalArchive.tsx).
 */
function StorageSection({ config }: { config: ServerConfigDto | null }) {
  const navigate = useNavigate();
  const [confirmClear, setConfirmClear] = useState(false);
  const [serverBytes, setServerBytes] = useState<number | null>(null);
  const [archive, setArchive] = useState<DetachStatusDto | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .syncStatus()
      .then((s) => alive && setServerBytes(s.reduce((sum, a) => sum + (a.contentBytes ?? 0), 0)))
      .catch(() => undefined);
    api.detach
      .status()
      .then((s) => alive && setArchive(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  async function clearCache() {
    await cache.delete();
    location.reload();
  }

  const archiveHint =
    archive?.state === 'running'
      ? `Running · ${archive.processed.toLocaleString()} of ${archive.total.toLocaleString()}`
      : archive?.state === 'done'
        ? `Last run moved ${archive.detached.toLocaleString()} messages`
        : archive?.state === 'error'
          ? 'Last run stopped — open to continue'
          : 'Remove mail from your provider, keep it in Maily';

  return (
    <>
      <SettingsGroup
        title="On this device"
        note="A temporary copy for speed and offline reading. Clearing it never touches the Maily server or the local archive — mail downloads again as you browse."
      >
        <PrefSegmented
          label="Keep on this device"
          prefKey="clientCacheDays"
          options={[
            { value: 7, label: '7 days' },
            { value: 30, label: '30 days' },
            { value: 90, label: '90 days' },
            { value: 365, label: '1 year' },
          ]}
        />
        <ActionRow
          label="Clear device cache"
          hint="Free space on this device"
          onClick={() => setConfirmClear(true)}
        />
      </SettingsGroup>

      <SettingsGroup title="On the Maily server">
        <InfoRow
          label="Server retention"
          hint="How far back the server keeps mail synced from your providers. Set in the server configuration."
          trailing={config ? windowLabel(config.cacheWindowDays) : '…'}
        />
        <InfoRow
          label="Server storage used"
          hint="Message bodies, original messages and downloaded attachments."
          trailing={serverBytes === null ? '…' : humanBytes(serverBytes)}
        />
      </SettingsGroup>

      <SettingsGroup
        title="Local archive"
        card
        note="Archived mail lives only on the Maily server, so keep the server’s data folder backed up."
      >
        <ActionRow
          label="Move mail to local archive"
          hint={archiveHint}
          icon={<DatabaseIcon className={ICON} />}
          chevron
          onClick={() => navigate('/settings/archive')}
        />
      </SettingsGroup>

      <ConfirmDialog
        open={confirmClear}
        title="Clear device cache?"
        message="This removes only the copy of mail stored on this device. The Maily server and your local archive are untouched, and mail downloads again as you browse."
        confirmLabel="Clear"
        onConfirm={() => {
          setConfirmClear(false);
          void clearCache();
        }}
        onCancel={() => setConfirmClear(false)}
      />
    </>
  );
}

/* ----------------------------------------------------------------- system */

/**
 * The one "Check for updates" for everything this install can update: the web build
 * the service worker serves (OTA) and, in the Android shell, the APK itself.
 *
 * The periodic checks in `pwa.ts` are silent and best-effort; a home-screen app that has
 * been resident for days may still run an old bundle. `pending` reflects the server/app
 * build mismatch, so the row reads as the fix for it. On Android the APK is asked first:
 * a newer APK turns the row into its Update (installing it restarts into the latest web
 * build anyway); otherwise the web check runs and may reload the page — `?section=` brings
 * Settings back here, and the silent APK check on mount picks the state up again.
 */
function UpdateRow({ pending, serverBuild }: { pending: boolean; serverBuild?: string }) {
  const updater = nativeAppUpdater();
  const apk = useUpdateState(updater);
  const [status, setStatus] = useState<'idle' | 'checking' | UpdateCheckResult>('idle');

  // Opening this screen is the moment to look for a newer APK; quiet unless it finds one.
  useEffect(() => {
    void updater?.check(false);
  }, [updater]);

  const run = async () => {
    setStatus('checking');
    if (updater) {
      await updater.check(true);
      if (apkHasAction(updater.getState())) {
        setStatus('idle');
        return;
      }
    }
    // On 'updating' the page reloads out from under us — leave the label as-is.
    setStatus(await checkForUpdate(pending));
  };

  if (updater && apkHasAction(apk)) {
    const permission = apk.phase === 'needsPermission';
    const text = describeUpdate(apk, 'Maily');
    return (
      <>
        <ActionRow
          label={permission ? 'Allow installing' : 'Update now'}
          hint={apk.phase === 'failed' ? <span className="text-danger">{text}</span> : text}
          tone="accent"
          icon={<RefreshIcon className={ICON} />}
          disabled={isBusy(apk)}
          onClick={() => void (permission ? updater.openInstallSettings() : updater.install())}
        />
        {apk.phase === 'downloading' && (
          <div className="px-4 pb-2">
            <progress className="w-full accent-accent" max={100} value={apk.percent} />
          </div>
        )}
      </>
    );
  }

  const apkCheckFailed = apk.phase === 'checkFailed';
  const failed = status === 'failed' || (status === 'current' && apkCheckFailed);
  const hint =
    status === 'checking'
      ? 'Checking…'
      : status === 'updating'
        ? 'Updating — reloading…'
        : failed
          ? 'Couldn’t check — you may be offline'
          : status === 'current'
            ? 'You’re on the latest version'
            : status === 'unsupported'
              ? 'No service worker here — reload the page for a new build'
              : pending
                ? `Build ${serverBuild ?? ''} is waiting on the server`
                : undefined;

  return (
    <ActionRow
      label={pending ? 'Update now' : 'Check for updates'}
      hint={failed ? <span className="text-danger">{hint}</span> : hint}
      tone={pending ? 'accent' : 'default'}
      icon={<RefreshIcon className={ICON} />}
      disabled={status === 'checking' || status === 'updating'}
      onClick={() => void run()}
    />
  );
}

/** An APK release the row should act on rather than check again. */
function apkHasAction(state: UpdateState): boolean {
  switch (state.phase) {
    case 'available':
    case 'needsPermission':
    case 'downloading':
    case 'installing':
    case 'failed':
    case 'handedOff':
      return true;
    default:
      return false;
  }
}

const UPDATE_IDLE: UpdateState = { phase: 'idle' };

function useUpdateState(updater: AppUpdater | null): UpdateState {
  return useSyncExternalStore(
    (onChange) => (updater ? updater.subscribe(onChange) : () => {}),
    () => (updater ? updater.getState() : UPDATE_IDLE),
  );
}

/**
 * Installed APK version and server address for the Capacitor shell — native builds only.
 * APK updates live in About's single "Check for updates" row.
 */
function NativeAndroidGroup() {
  const [serverUrl, setServerUrl] = useState('');
  const [version, setVersion] = useState('');
  const [status, setStatus] = useState('Loading Android app information…');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    void getNativeAppInfo()
      .then((info) => {
        if (!alive || !info) return;
        setServerUrl(info.serverUrl);
        setVersion(`${info.versionName} (${info.versionCode})`);
        setStatus('');
      })
      .catch((error: unknown) => {
        if (alive)
          setStatus(error instanceof Error ? error.message : 'Could not read app details.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const save = async () => {
    setSaving(true);
    setStatus('Saving server address…');
    try {
      await configureNativeServer(serverUrl);
      setStatus('Restarting with the new server…');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save the server address.');
      setSaving(false);
    }
  };

  return (
    <SettingsGroup
      title="Android app"
      note="The server address is stored only on this device. Applying it restarts Maily."
    >
      <InfoRow label="Installed version" hint={status || undefined} trailing={version || '…'} />
      <label className="block px-4 py-2.5">
        <span className="mb-1.5 block text-base">Maily server address</span>
        <div className="flex gap-2">
          <input
            type="url"
            inputMode="url"
            autoComplete="url"
            value={serverUrl}
            onChange={(event) => setServerUrl(event.target.value)}
            placeholder="https://mail.example.com"
            className="min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 py-2 text-[15px] outline-none focus:border-accent"
          />
          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className={TONAL_BUTTON}
          >
            Apply
          </button>
        </div>
      </label>
    </SettingsGroup>
  );
}

/** Which build runs here, whether the server has a newer one, and the Android shell. */
function SystemSection({ config }: { config: ServerConfigDto | null }) {
  const stale = !!config && config.buildId !== __BUILD_ID__;
  return (
    <>
      {/* The bundled build id is what the service worker is actually serving —
          comparing it against the server's proves whether an update has landed here. */}
      <SettingsGroup title="About">
        <InfoRow
          label="Maily"
          hint={
            <>
              Build <span className="font-mono">{__BUILD_ID__}</span> ·{' '}
              {new Date(__BUILT_AT__).toLocaleString()}
            </>
          }
        />
        <UpdateRow pending={stale} serverBuild={config?.buildId} />
      </SettingsGroup>

      {isNativeAndroid() && <NativeAndroidGroup />}
    </>
  );
}

/* ------------------------------------------------------------------ shell */

const SECTION_ICONS: Record<SettingsSectionId, ComponentType<SVGProps<SVGSVGElement>>> = {
  accounts: MailIcon,
  appearance: PaletteIcon,
  list: ListIcon,
  reading: MailOpenIcon,
  composing: PencilIcon,
  rules: FilterIcon,
  contacts: UsersIcon,
  notifications: BellIcon,
  privacy: ShieldIcon,
  sync: RefreshIcon,
  storage: DatabaseIcon,
  system: InfoIcon,
};

/**
 * Settings, grouped by task (see `ui/settingsSections.ts`). A phone shows the section
 * menu and drills into one at a time — Android's Back pops the drill first, like every
 * other overlay in the app — while a wide window keeps the menu as a sidebar beside the
 * open section.
 *
 * The open section is kept in `?section=` (replaced, not pushed), so coming back from a
 * screen opened out of Settings — the local archive — lands on the section it came from.
 *
 * Only the open section is mounted, so a section's fetches and polling start when it
 * is reached and stop when it is left.
 */
export function Settings() {
  const navigate = useNavigate();
  const accounts = useAccounts();
  const wide = useMediaQuery('(min-width: 768px)');
  const [params, setParams] = useSearchParams();
  const [config, setConfig] = useState<ServerConfigDto | null>(null);

  // Server config is static for the session — fetch once, shared by Storage and System.
  useEffect(() => {
    let alive = true;
    api
      .config()
      .then((c) => alive && setConfig(c))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const opened = settingsSection(params.get('section'));
  const setSection = (id: SettingsSectionId | null) =>
    setParams(id ? { section: id } : {}, { replace: true });
  // A wide window always has a section on screen; a phone starts on the bare menu.
  const current = opened ?? (wide ? (SETTINGS_SECTIONS[0] ?? null) : null);
  const drilled = !wide && opened !== null;

  // Back out of the drill before leaving Settings — same contract as the drawer/dialogs.
  useBackHandler(drilled, () => setSection(null));

  return (
    <div className={`flex h-full flex-col ${GUTTER}`}>
      <header className={`${SETTINGS_COLUMN} safe-top sticky top-0 z-10 bg-bg`}>
        <div className="flex items-center gap-1 px-2 py-2">
          <button
            onClick={() => (drilled ? setSection(null) : navigate(-1))}
            className="rounded-full p-2 active:bg-surface-2"
            aria-label={drilled ? 'Back to settings' : 'Back'}
          >
            <BackIcon />
          </button>
          <h1 className="flex-1 truncate text-lg font-medium">
            {drilled && opened ? opened.label : 'Settings'}
          </h1>
        </div>
      </header>

      <div className={`${SETTINGS_COLUMN} flex min-h-0 flex-1 bg-bg`}>
        {!drilled && (
          <nav
            aria-label="Settings sections"
            className={`overflow-y-auto no-scrollbar ${
              wide ? 'w-72 shrink-0 px-2 py-1' : 'flex-1 py-1'
            }`}
          >
            {SETTINGS_SECTIONS.map((s) => {
              const Icon = SECTION_ICONS[s.id];
              const active = wide && current?.id === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => setSection(s.id)}
                  aria-current={current?.id === s.id ? 'page' : undefined}
                  className={`flex w-full items-center gap-4 text-left ${
                    wide
                      ? `rounded-full px-4 py-2.5 ${active ? 'bg-tonal text-on-tonal' : 'active:bg-surface-2'}`
                      : 'px-4 py-2.5 active:bg-surface-2'
                  }`}
                >
                  <Icon className={`size-5 shrink-0 ${active ? 'text-on-tonal' : 'text-muted'}`} />
                  {wide ? (
                    <span className="min-w-0 flex-1 truncate text-[15px] font-medium">
                      {s.label}
                    </span>
                  ) : (
                    <>
                      <RowText label={s.label} hint={s.hint} />
                      <ChevronRightIcon className="size-5 shrink-0 text-faint" />
                    </>
                  )}
                </button>
              );
            })}
          </nav>
        )}

        {current && (wide || drilled) && (
          <main className="min-w-0 flex-1 overflow-y-auto no-scrollbar pb-10">
            {/* Capped so a wide window doesn't stretch rows and hint text across the
                whole pane; a no-op at phone widths. */}
            <div className={NARROW_COLUMN}>
              {wide && <h2 className="px-4 pb-1 pt-3 text-xl font-medium">{current.label}</h2>}
              {current.id === 'accounts' && <AccountsSection accounts={accounts} />}
              {current.id === 'appearance' && <AppearanceSection />}
              {current.id === 'list' && <ListSection />}
              {current.id === 'reading' && <ReadingSection />}
              {current.id === 'composing' && <ComposingSection accounts={accounts} />}
              {current.id === 'rules' && <RulesSection accounts={accounts} />}
              {current.id === 'contacts' && <ContactsSection />}
              {current.id === 'notifications' && <NotificationsSection />}
              {current.id === 'privacy' && <PrivacySection />}
              {current.id === 'sync' && <SyncSection accounts={accounts} />}
              {current.id === 'storage' && <StorageSection config={config} />}
              {current.id === 'system' && <SystemSection config={config} />}
            </div>
          </main>
        )}
      </div>
    </div>
  );
}
