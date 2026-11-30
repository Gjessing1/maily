import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AccountDto, DetachPreviewDto, DetachRequest, DetachStatusDto } from '@maily/shared';
import { api } from '../api/client';
import { useAccounts } from '../state/data';
import { GUTTER, NARROW_COLUMN, PAGE } from '../ui/layout';
import { BackIcon, CheckIcon, InfoIcon } from '../ui/icons';
import { humanBytes } from '../ui/format';
import {
  AccountAvatar,
  accountDetail,
  accountName,
  providerLabel,
} from '../components/AccountAvatar';
import {
  PRIMARY_BUTTON,
  Radio,
  RowText,
  SegmentedControl,
  SettingsGroup,
  TONAL_BUTTON,
} from '../components/SettingsControls';

type Range = 'before' | 'between' | 'all';

const fmtMonth = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short' }) : '—';

/** Start of a `yyyy-mm-dd` day in the browser's local timezone, epoch ms. */
const dayStartMs = (d: string): number => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, day).getTime();
};
/** End of a `yyyy-mm-dd` day, exclusive — next local midnight (DST-safe) — so the whole day is included. */
const dayEndMs = (d: string): number => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, day + 1).getTime();
};

const DATE_INPUT =
  'rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus:border-accent disabled:opacity-50';

/**
 * Move mail to the local archive: remove an account's mail from its provider while the
 * complete copy stays on the Maily server.
 *
 * Its own screen rather than a Settings panel, because it is the one thing in Settings
 * that changes the user's mailbox at the provider. The flow walks the decision in order —
 * account, date range, a preview that verifies every message has a complete local copy,
 * then an explicit acknowledgement — and nothing is preselected that would widen the
 * scope: the account must be picked (when there is more than one) and the range starts
 * on "Older than" with no date, never on all mail.
 *
 * Any change to the account or range discards the preview, so the count acknowledged is
 * always the count that runs. Mail without a complete local `.eml` is never removed
 * (the server skips it); the run moves each provider copy to the provider's Trash.
 */
export function LocalArchive() {
  const navigate = useNavigate();
  const accounts = useAccounts() ?? [];
  const [accountId, setAccountId] = useState('');
  const [range, setRange] = useState<Range>('before');
  const [before, setBefore] = useState(''); // yyyy-mm-dd
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [preview, setPreview] = useState<DetachPreviewDto | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [status, setStatus] = useState<DetachStatusDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // A single account needs no choosing.
  const only = accounts.length === 1 ? accounts[0] : undefined;
  useEffect(() => {
    if (only && accountId !== only.id) setAccountId(only.id);
  }, [only, accountId]);

  // Any change to what would be archived invalidates the preview and the acknowledgement.
  useEffect(() => {
    setPreview(null);
    setAcknowledged(false);
    setError(null);
  }, [accountId, range, before, from, to]);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.detach.status());
    } catch {
      /* transient — keep the last status */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Poll every 2s only while a run is in flight.
  const running = status?.state === 'running';
  useEffect(() => {
    if (running && !pollRef.current) {
      pollRef.current = setInterval(() => void refreshStatus(), 2000);
    } else if (!running && pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [running, refreshStatus]);

  const account = accounts.find((a) => a.id === accountId);
  const provider = account ? providerLabel(account) : 'the provider';

  const request = (): DetachRequest | null => {
    if (!accountId) return null;
    if (range === 'before')
      return before ? { accountId, scope: 'cutoff', cutoffMs: dayStartMs(before) } : null;
    if (range === 'between') {
      if (!from && !to) return null;
      return {
        accountId,
        scope: 'range',
        fromMs: from ? dayStartMs(from) : undefined,
        toMs: to ? dayEndMs(to) : undefined,
      };
    }
    return { accountId, scope: 'all' };
  };
  const ready = request() !== null;

  const runPreview = async () => {
    const req = request();
    if (!req) return;
    setBusy(true);
    setError(null);
    try {
      setPreview(await api.detach.dryRun(req));
    } catch (e) {
      setError((e as Error).message || 'Couldn’t preview — try again.');
    } finally {
      setBusy(false);
    }
  };

  const runArchive = async () => {
    const req = request();
    if (!req || !preview || !acknowledged) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await api.detach.run(req));
      setPreview(null);
      setAcknowledged(false);
    } catch (e) {
      setError((e as Error).message || 'Couldn’t start — nothing was changed.');
    } finally {
      setBusy(false);
    }
  };

  const locked = running || busy;
  const canRun = !!preview && preview.safe > 0 && acknowledged && !locked;

  return (
    <div className={`flex h-full flex-col ${GUTTER}`}>
      <header className={`${NARROW_COLUMN} safe-top sticky top-0 z-10 bg-bg`}>
        <div className="flex items-center gap-1 px-2 py-2">
          <button
            onClick={() => navigate(-1)}
            className="rounded-full p-2 active:bg-surface-2"
            aria-label="Back"
          >
            <BackIcon />
          </button>
          <h1 className="flex-1 truncate text-lg font-medium">Move to local archive</h1>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto no-scrollbar">
        <div className={`${NARROW_COLUMN} ${PAGE} pb-12`}>
          <p className="px-4 pt-2 text-sm leading-5 text-muted">
            Keep mail on your Maily server and remove it from your email provider — to free space at
            the provider or stop depending on it. Archived mail stays in Maily with a “Local” tag,
            searchable as before. The provider copies go to its Trash, where they can be recovered
            for about 30 days.
          </p>

          {status && status.state !== 'idle' && <RunStatus status={status} accounts={accounts} />}

          <SettingsGroup title="1. Account">
            {accounts.length === 0 && (
              <p className="px-4 py-2.5 text-sm text-muted">No accounts configured.</p>
            )}
            <div role="radiogroup" aria-label="Account">
              {accounts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={a.id === accountId}
                  disabled={locked}
                  onClick={() => setAccountId(a.id)}
                  className="flex w-full items-center gap-4 px-4 py-2.5 text-left active:bg-surface-2 disabled:opacity-50"
                >
                  <AccountAvatar account={a} size={36} />
                  <RowText label={accountName(a)} hint={accountDetail(a)} />
                  <Radio on={a.id === accountId} />
                </button>
              ))}
            </div>
          </SettingsGroup>

          <SettingsGroup title="2. Date range">
            <div className="px-4 py-2.5">
              <SegmentedControl<Range>
                label="Date range"
                value={range}
                disabled={locked}
                onSelect={setRange}
                options={[
                  { value: 'before', label: 'Older than' },
                  { value: 'between', label: 'Between' },
                  { value: 'all', label: 'All mail' },
                ]}
              />
            </div>
            {range === 'before' && (
              <label className="flex items-center gap-4 px-4 py-2.5">
                <RowText label="Received before" hint="Mail from this day on stays put." />
                <input
                  type="date"
                  value={before}
                  onChange={(e) => setBefore(e.target.value)}
                  disabled={locked}
                  className={DATE_INPUT}
                />
              </label>
            )}
            {range === 'between' && (
              <>
                <label className="flex items-center gap-4 px-4 py-2.5">
                  <RowText label="From" />
                  <input
                    type="date"
                    value={from}
                    max={to || undefined}
                    onChange={(e) => setFrom(e.target.value)}
                    disabled={locked}
                    className={DATE_INPUT}
                  />
                </label>
                <label className="flex items-center gap-4 px-4 py-2.5">
                  <RowText label="To" />
                  <input
                    type="date"
                    value={to}
                    min={from || undefined}
                    onChange={(e) => setTo(e.target.value)}
                    disabled={locked}
                    className={DATE_INPUT}
                  />
                </label>
                <p className="px-4 text-[13px] leading-5 text-muted">
                  Both days are included. Leave one blank for an open-ended range.
                </p>
              </>
            )}
            {range === 'all' && (
              <p className="px-4 py-1 text-[13px] leading-5 text-muted">
                Every message on {account ? accountName(account) : 'the account'}, including this
                week’s.
              </p>
            )}
          </SettingsGroup>

          <SettingsGroup title="3. Preview">
            <div className="px-4 py-2.5">
              <button
                type="button"
                onClick={() => void runPreview()}
                disabled={!ready || locked}
                className={TONAL_BUTTON}
              >
                {busy && !preview ? 'Checking…' : 'Preview affected mail'}
              </button>
              {!ready && !locked && (
                <p className="mt-2 text-[13px] leading-5 text-muted">
                  {!accountId ? 'Pick an account first.' : 'Pick a date first.'}
                </p>
              )}
            </div>
            {preview && <PreviewCard preview={preview} provider={provider} />}
          </SettingsGroup>

          {preview && preview.safe > 0 && (
            <SettingsGroup title="4. Confirm">
              <label className="flex items-start gap-4 px-4 py-2.5">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                  disabled={locked}
                  className="mt-1 size-5 shrink-0 accent-[var(--color-accent)]"
                />
                <span className="text-sm leading-5 text-fg">
                  I understand that {preview.safe.toLocaleString()} message
                  {preview.safe === 1 ? '' : 's'} will be removed from {account?.email ?? provider}{' '}
                  and moved to {provider}’s Trash. Maily keeps the complete copies.
                </span>
              </label>
              <div className="px-4 pt-2">
                <button
                  type="button"
                  onClick={() => void runArchive()}
                  disabled={!canRun}
                  className={PRIMARY_BUTTON}
                >
                  Move {preview.safe.toLocaleString()} to local archive
                </button>
              </div>
            </SettingsGroup>
          )}

          {error && <p className="px-4 pt-4 text-sm text-danger">{error}</p>}
        </div>
      </main>
    </div>
  );
}

/** Line in the preview's verification list. */
function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3 text-sm leading-5">
      {ok ? (
        <CheckIcon className="mt-px size-5 shrink-0 text-accent" />
      ) : (
        <InfoIcon className="mt-px size-5 shrink-0 text-muted" />
      )}
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/** Dry-run result: how much is in range, and how much of it is verified safe to remove. */
function PreviewCard({ preview, provider }: { preview: DetachPreviewDto; provider: string }) {
  if (preview.total === 0) {
    return (
      <div className="mx-4 mt-1 rounded-2xl bg-surface p-4 text-sm text-muted">
        Nothing in this range is still stored at {provider}.
      </div>
    );
  }
  return (
    <div className="mx-4 mt-1 rounded-2xl bg-surface p-4">
      <p className="text-2xl font-medium tabular-nums text-fg">
        {preview.safe.toLocaleString()}
        <span className="ml-2 text-sm font-normal text-muted">
          of {preview.total.toLocaleString()} message{preview.total === 1 ? '' : 's'} can be moved
        </span>
      </p>
      {preview.safe > 0 && (
        <p className="mt-1 text-sm text-muted tabular-nums">
          {fmtMonth(preview.oldest)} – {fmtMonth(preview.newest)} ·{' '}
          {humanBytes(preview.estimatedBytes)} on the Maily server
        </p>
      )}
      <ul className="mt-3 space-y-2">
        {preview.safe > 0 && (
          <Check ok>
            Complete local copy verified for {preview.safe.toLocaleString()} — the full original
            message, attachments included, is stored on the Maily server.
          </Check>
        )}
        {preview.unsafe > 0 && (
          <Check ok={false}>
            {preview.unsafe.toLocaleString()} without a complete local copy will stay at {provider}.
            {preview.unsafeSamples.length > 0 && (
              <span className="mt-0.5 block text-[13px] text-muted">
                {preview.unsafeSamples.join(' · ')}
                {preview.unsafe > preview.unsafeSamples.length ? ' …' : ''}
              </span>
            )}
          </Check>
        )}
      </ul>
    </div>
  );
}

/** The server-wide archive job: live progress, or how the last run ended. */
function RunStatus({ status, accounts }: { status: DetachStatusDto; accounts: AccountDto[] }) {
  const account = accounts.find((a) => a.id === status.accountId);
  const who = account ? accountName(account) : 'an account';
  const pct = status.total > 0 ? Math.round((status.processed / status.total) * 100) : 0;
  return (
    <div className="mx-4 mt-4 rounded-2xl bg-surface p-4" aria-live="polite">
      {status.state === 'running' ? (
        <>
          <p className="text-base text-fg">Moving mail from {who}…</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div
              className="h-full rounded-full bg-accent transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="mt-1.5 text-sm text-muted tabular-nums">
            {status.processed.toLocaleString()} of {status.total.toLocaleString()} ·{' '}
            {status.detached.toLocaleString()} moved
            {status.failed ? ` · ${status.failed.toLocaleString()} failed` : ''}
          </p>
        </>
      ) : status.state === 'done' ? (
        <>
          <p className="text-base text-fg">Last run finished</p>
          <p className="mt-0.5 text-sm text-muted">
            Moved {status.detached.toLocaleString()} from {who}
            {status.skippedUnsafe
              ? ` · kept ${status.skippedUnsafe.toLocaleString()} without a local copy at the provider`
              : ''}
            {status.failed ? ` · ${status.failed.toLocaleString()} failed` : ''}.
          </p>
        </>
      ) : (
        <>
          <p className="text-base text-danger">Last run stopped</p>
          <p className="mt-0.5 text-sm text-muted">
            {status.error ?? 'Unknown error'}. Mail already moved stays archived; run again to
            continue.
          </p>
        </>
      )}
    </div>
  );
}
