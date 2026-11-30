/**
 * Building blocks for the Settings screens.
 *
 * The layout is deliberately flat: a group is a sentence-case heading over plain rows,
 * separated by space rather than rules. Cards are kept for the few things that are a
 * distinct piece of functionality (the reading-pane previews, the local archive).
 *
 * Type scale: a setting's title is 16px, its description 14px in the secondary text
 * colour; a group's footnote is 13px. Rows use 10px vertical padding — compact, with a
 * two-line row still landing at the 64px Material list height.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useBackHandler } from '../state/backButton';
import { ChevronRightIcon } from '../ui/icons';

/* ---------------------------------------------------------------- layout */

/** One titled block of rows. `card` sets it on a raised surface instead of flat. */
export function SettingsGroup({
  title,
  note,
  card = false,
  children,
}: {
  title?: string;
  note?: ReactNode;
  card?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="mt-5 first:mt-3">
      {title && <h2 className="px-4 pb-1 pt-1 text-sm font-medium text-accent">{title}</h2>}
      <div className={card ? 'mx-4 overflow-hidden rounded-2xl bg-surface' : undefined}>
        {children}
      </div>
      {note && <div className="px-4 pt-1.5 text-[13px] leading-5 text-muted">{note}</div>}
    </section>
  );
}

/** Title and optional description, the left side of every row. */
export function RowText({
  label,
  hint,
  className = '',
}: {
  label: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <span className={`min-w-0 flex-1 ${className}`}>
      <span className="block text-base leading-6 text-fg">{label}</span>
      {hint && <span className="block text-sm leading-5 text-muted">{hint}</span>}
    </span>
  );
}

const ROW = 'flex w-full items-center gap-4 px-4 py-2.5 text-left';
const PRESSABLE = 'active:bg-surface-2 disabled:opacity-50';

/** A non-interactive row: a label with an optional value or control on the right. */
export function InfoRow({
  label,
  hint,
  icon,
  trailing,
}: {
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className={ROW}>
      {icon}
      <RowText label={label} hint={hint} />
      {trailing !== undefined && (
        <span className="shrink-0 text-sm text-muted tabular-nums">{trailing}</span>
      )}
    </div>
  );
}

/** A tappable row: opens something (chevron) or runs an action. */
export function ActionRow({
  label,
  hint,
  icon,
  chevron = false,
  tone = 'default',
  disabled,
  onClick,
}: {
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  chevron?: boolean;
  /** `accent` for an inline "add"/"refresh" style action. */
  tone?: 'default' | 'accent';
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`${ROW} ${PRESSABLE}`}>
      {icon && (
        <span className={`flex shrink-0 ${tone === 'accent' ? 'text-accent' : 'text-muted'}`}>
          {icon}
        </span>
      )}
      <RowText
        label={tone === 'accent' ? <span className="text-accent">{label}</span> : label}
        hint={hint}
      />
      {chevron && <ChevronRightIcon className="size-5 shrink-0 text-faint" />}
    </button>
  );
}

/* ---------------------------------------------------------------- switch */

/** The on/off track. Presentational — the row around it owns the button semantics. */
export function Switch({ on }: { on: boolean }) {
  return (
    <span
      className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${
        on ? 'bg-accent' : 'bg-surface-3'
      }`}
    >
      {/* left-0: a button's centred text-align would otherwise shift the knob's static position. */}
      <span
        className={`absolute left-0 top-0.5 size-5 rounded-full shadow-sm transition-transform ${
          on ? 'translate-x-[18px] bg-on-accent' : 'translate-x-0.5 bg-muted'
        }`}
      />
    </span>
  );
}

/** A row that is one big switch. */
export function ToggleRow({
  label,
  hint,
  icon,
  checked,
  disabled,
  onChange,
}: {
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`${ROW} ${PRESSABLE}`}
    >
      {icon && <span className="flex shrink-0 text-muted">{icon}</span>}
      <RowText label={label} hint={hint} />
      <Switch on={checked} />
    </button>
  );
}

/* ------------------------------------------------------------- segmented */

export interface Choice<V> {
  value: V;
  label: string;
}

/**
 * A connected segmented control: one outlined pill split into equal segments, the
 * chosen one filled with the tonal container. For short, mutually exclusive option
 * sets (two to five) that are worth seeing at a glance.
 */
export function SegmentedControl<V>({
  value,
  options,
  onSelect,
  label,
  disabled,
}: {
  value: V;
  options: readonly Choice<V>[];
  onSelect: (value: V) => void;
  /** Accessible name for the group. */
  label: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex h-9 w-full overflow-hidden rounded-full border border-surface-3"
    >
      {options.map((o, i) => {
        const selected = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onSelect(o.value)}
            className={`min-w-0 flex-1 truncate px-2 text-sm font-medium transition-colors disabled:opacity-50 ${
              i > 0 ? 'border-l border-surface-3' : ''
            } ${selected ? 'bg-tonal text-on-tonal' : 'text-muted active:bg-surface-2'}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A setting whose options sit in a segmented control under its title. */
export function SegmentedRow<V>({
  label,
  hint,
  value,
  options,
  onSelect,
}: {
  label: string;
  hint?: ReactNode;
  value: V;
  options: readonly Choice<V>[];
  onSelect: (value: V) => void;
}) {
  return (
    <div className="px-4 py-2.5">
      <RowText label={label} hint={hint} className="block" />
      <div className="mt-2">
        <SegmentedControl value={value} options={options} onSelect={onSelect} label={label} />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- dialog */

export interface DialogChoice<V> extends Choice<V> {
  /** Optional second line, e.g. an example of the format. */
  detail?: string;
}

/**
 * A single-choice dialog: radio list, picking one applies it and closes. Dismisses on
 * the backdrop, Escape and Android Back.
 */
export function SelectDialog<V>({
  open,
  title,
  value,
  options,
  onSelect,
  onClose,
}: {
  open: boolean;
  title: string;
  value: V;
  options: readonly DialogChoice<V>[];
  onSelect: (value: V) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  useBackHandler(open, onClose);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <button
        type="button"
        aria-label="Cancel"
        onClick={onClose}
        className="absolute inset-0 bg-black/55"
      />
      <div className="relative w-full max-w-sm rounded-3xl bg-surface py-5 shadow-xl">
        <h2 id={titleId} className="px-6 pb-3 text-lg font-medium text-fg">
          {title}
        </h2>
        <div role="radiogroup" aria-labelledby={titleId} className="max-h-[60vh] overflow-y-auto">
          {options.map((o) => {
            const selected = o.value === value;
            return (
              <button
                key={String(o.value)}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  onSelect(o.value);
                  onClose();
                }}
                className="flex w-full items-center gap-4 px-6 py-2.5 text-left active:bg-surface-2"
              >
                <Radio on={selected} />
                <RowText label={o.label} hint={o.detail} />
              </button>
            );
          })}
        </div>
        <div className="flex justify-end px-4 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-4 py-2 text-sm font-medium text-accent active:bg-surface-2"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Radio indicator. Presentational. */
export function Radio({ on }: { on: boolean }) {
  return (
    <span
      className={`flex size-5 shrink-0 items-center justify-center rounded-full border-2 ${
        on ? 'border-accent' : 'border-muted'
      }`}
    >
      {on && <span className="size-2.5 rounded-full bg-accent" />}
    </span>
  );
}

/**
 * A setting that shows its current value as the description and changes it through a
 * {@link SelectDialog} — for options that are long, many, or rarely changed.
 */
export function DialogSelectRow<V>({
  label,
  value,
  options,
  onSelect,
  icon,
}: {
  label: string;
  value: V;
  options: readonly DialogChoice<V>[];
  onSelect: (value: V) => void;
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <>
      <ActionRow
        label={label}
        hint={current ? current.label : undefined}
        icon={icon}
        onClick={() => setOpen(true)}
      />
      <SelectDialog
        open={open}
        title={label}
        value={value}
        options={options}
        onSelect={onSelect}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/* --------------------------------------------------------------- buttons */

/** Filled tonal button — secondary actions inside a row or card. */
export const TONAL_BUTTON =
  'rounded-full bg-tonal px-4 py-2 text-sm font-medium text-on-tonal active:opacity-80 disabled:opacity-50';

/** Filled accent button — the one primary action on a screen. */
export const PRIMARY_BUTTON =
  'rounded-full bg-accent px-4 py-2 text-sm font-medium text-on-accent active:opacity-80 disabled:opacity-40';
