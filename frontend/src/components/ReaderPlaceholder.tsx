import { MailIcon } from '../ui/icons';

/** Empty split reading pane: a quiet outlined envelope above a one-line prompt. */
export function ReaderPlaceholder() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-faint">
      <MailIcon className="size-10 text-faint/60" strokeWidth={1.25} />
      Select a message to read it here.
    </div>
  );
}
