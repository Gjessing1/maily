/**
 * Lightweight rich-text composer. A `contentEditable` surface —
 * no editor dependency, in keeping with the project's hand-rolled UI. Emits HTML
 * via `onChange`; the caller derives the plain-text alternative (see htmlText.ts).
 *
 * Formatting comes from three sources, all converging on the same DOM:
 *  - a toolbar (bold / italic / underline / lists / link),
 *  - keyboard shortcuts (Ctrl/⌘+B, +I, +U, +K),
 *  - Markdown auto-format: block markers (`#`, `##`, `###`, `-`, `*`, `1.`, `>`)
 *    fire on Space at line start; inline `**bold**`, `*italic*`/`_italic_` and
 *    `` `code` `` convert as you type the closing delimiter.
 *
 * The element is uncontrolled: `initialHtml` seeds it once on mount so the caret
 * never jumps. `resetKey` forces a reseed (e.g. when a draft is restored).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BoldIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  UnderlineIcon,
} from '../ui/icons';
import { PAGE, READING_COLUMN } from '../ui/layout';

interface Props {
  children?: ReactNode;
  initialHtml?: string;
  onChange: (html: string) => void;
  placeholder?: string;
  className?: string;
  /** Change this to force the editor to reseed from `initialHtml`. */
  resetKey?: string | number;
  /** Upload local images dropped/pasted into the body and return editor previews. */
  onInlineImages?: (files: File[]) => Promise<InlineImage[]>;
}

export interface InlineImage {
  uploadId: string;
  previewSrc: string;
  filename: string;
}

// execCommand is deprecated but remains the only cross-browser primitive for rich
// editing in contentEditable; the modern replacement (a custom transform layer)
// is far heavier than this composer warrants.
function exec(command: string, value?: string): void {
  document.execCommand(command, false, value);
}

/** Escape a string for safe interpolation into an HTML attribute or text node. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Add a default scheme to a bare URL so `example.com` becomes a real link. */
function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  // Leave explicit schemes (http, https, mailto, tel, …) untouched.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/** Remove `count` characters immediately before the collapsed caret. */
function deleteBeforeCaret(node: Node, offset: number, count: number): void {
  const range = document.createRange();
  range.setStart(node, offset - count);
  range.setEnd(node, offset);
  range.deleteContents();
  // Collapse the live selection to the deletion point. deleteContents only mutates
  // the throwaway range, leaving the document selection stale — a following
  // execCommand (insertText / formatBlock) would then target the wrong place.
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Wrap [start,end) of a text node in `tag`, placing the caret just after it. */
function wrapRange(node: Text, start: number, end: number, tag: string, inner: string): void {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  range.deleteContents();

  const el = document.createElement(tag);
  el.textContent = inner;
  range.insertNode(el);

  // A zero-width text node after the element gives the caret somewhere outside the
  // formatted run to land, so continued typing isn't swallowed into the bold/italic.
  // ZWSP is stripped on serialize (htmlText.ts) so it never reaches the wire.
  const tail = document.createTextNode('\u200b');
  el.after(tail);
  const after = document.createRange();
  after.setStart(tail, 1);
  after.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(after);
}

const INLINE_RULES: { re: RegExp; tag: string }[] = [
  { re: /\*\*([^*\n]+?)\*\*$/, tag: 'strong' },
  { re: /__([^_\n]+?)__$/, tag: 'strong' },
  { re: /(?<![*\w])\*([^*\n]+?)\*$/, tag: 'em' },
  { re: /(?<![_\w])_([^_\n]+?)_$/, tag: 'em' },
  { re: /`([^`\n]+?)`$/, tag: 'code' },
];

/** Convert a just-completed inline Markdown run at the caret. Returns true if it did. */
function tryInlineMarkdown(): boolean {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.anchorNode) return false;
  const node = sel.anchorNode;
  if (node.nodeType !== Node.TEXT_NODE) return false;
  const offset = sel.anchorOffset;
  const before = (node.textContent ?? '').slice(0, offset);

  for (const { re, tag } of INLINE_RULES) {
    const m = re.exec(before);
    if (m?.[1]) {
      wrapRange(node as Text, offset - m[0].length, offset, tag, m[1]);
      return true;
    }
  }
  return false;
}

/**
 * Replace a line container with a block element of `tag`, carrying its content
 * across (a lone `<br>` placeholder is dropped; an empty line is seeded with a
 * ZWSP so the caret has somewhere to land). `line` is the direct child of the
 * editor root holding the caret — a block element (`<div>`/`<p>`) or a bare text
 * node. Returns the new element. Exported for unit tests.
 */
export function replaceLineWithBlock(line: ChildNode, tag: string): HTMLElement {
  const doc = line.ownerDocument ?? document;
  const el = doc.createElement(tag);
  if (line.nodeType === Node.ELEMENT_NODE) {
    for (const child of Array.from(line.childNodes)) {
      if (child.nodeName === 'BR') continue;
      el.appendChild(child);
    }
  } else if (line.textContent) {
    el.appendChild(doc.createTextNode(line.textContent));
  }
  if (!el.firstChild) el.appendChild(doc.createTextNode('​'));
  line.replaceWith(el);
  return el;
}

/**
 * Turn the caret's current line into a `<tag>` block, then drop the caret at the
 * end of it. Built on plain DOM rather than `execCommand('formatBlock')`, which is
 * unsupported on iOS WebKit (where `bold`/`italic` work but `formatBlock` silently
 * no-ops) — so #/##/### and `>` never applied in the installed PWA. ZWSP seeds are
 * stripped on serialize (htmlText.ts) so they never reach the wire.
 */
function setBlock(root: HTMLElement, tag: string): void {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.anchorNode) return;
  // Climb to the line: the direct child of the editor root containing the caret.
  let line: ChildNode = sel.anchorNode as ChildNode;
  while (line.parentNode && line.parentNode !== root) {
    line = line.parentNode as unknown as ChildNode;
  }
  if (line.parentNode !== root) return; // caret escaped the editor — bail
  const el = replaceLineWithBlock(line, tag);
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Block-level Markdown markers, keyed by the text typed before the triggering Space. */
function applyBlockMarkdown(marker: string, root: HTMLElement): boolean {
  // Headings/blockquote are built by hand (setBlock) so they apply on iOS WebKit;
  // list commands stay on execCommand, which WebKit does support.
  switch (marker) {
    case '#':
      setBlock(root, 'h1');
      return true;
    case '##':
      setBlock(root, 'h2');
      return true;
    case '###':
      setBlock(root, 'h3');
      return true;
    case '-':
    case '*':
      exec('insertUnorderedList');
      return true;
    case '>':
      setBlock(root, 'blockquote');
      return true;
    default:
      if (/^\d+\.$/.test(marker)) {
        exec('insertOrderedList');
        return true;
      }
      return false;
  }
}

export function RichTextEditor({
  children,
  initialHtml,
  onChange,
  placeholder,
  className,
  resetKey,
  onInlineImages,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // The caret/selection at the moment the link dialog opened. A dialog input steals
  // focus and collapses the editor selection, so we stash the range and restore it
  // before inserting the anchor.
  const savedRange = useRef<Range | null>(null);
  const [linkDraft, setLinkDraft] = useState<{ url: string; text: string } | null>(null);

  // Seed once on mount, and again whenever resetKey changes (draft restore).
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = initialHtml ?? '';
  }, [resetKey, initialHtml]);

  const emit = (): void => {
    if (ref.current) onChange(ref.current.innerHTML);
  };

  function applyFormat(command: string): void {
    ref.current?.focus({ preventScroll: true });
    exec(command);
    emit();
  }

  /** Open the link dialog, seeding the display text from the current selection. */
  function openLinkDialog(): void {
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    // Only keep a selection that lives inside this editor.
    savedRange.current =
      range && ref.current?.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
    setLinkDraft({ url: '', text: savedRange.current?.toString() ?? '' });
  }

  /** Insert the composed link at the saved selection and close the dialog. */
  function applyLink(): void {
    const draft = linkDraft;
    setLinkDraft(null);
    if (!draft) return;
    const href = normalizeUrl(draft.url);
    if (!href) return;
    const text = draft.text.trim() || href;

    ref.current?.focus();
    const sel = window.getSelection();
    if (savedRange.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
    savedRange.current = null;
    // insertHTML replaces the selection (if any) with the anchor, so a selection's
    // text is swapped for the chosen display text rather than left orphaned.
    exec('insertHTML', `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`);
    emit();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        exec('bold');
        emit();
        return;
      }
      if (key === 'i') {
        e.preventDefault();
        exec('italic');
        emit();
        return;
      }
      if (key === 'u') {
        e.preventDefault();
        applyFormat('underline');
        return;
      }
      if (key === 'k') {
        e.preventDefault();
        openLinkDialog();
        return;
      }
    }

    // Block markdown fires on Space when the line so far is just a marker.
    if (e.key === ' ') {
      const sel = window.getSelection();
      if (sel?.isCollapsed && sel.anchorNode?.nodeType === Node.TEXT_NODE) {
        const node = sel.anchorNode;
        const offset = sel.anchorOffset;
        const before = (node.textContent ?? '').slice(0, offset).replace(/\u00a0/g, ' ');
        const m = /^(#{1,3}|[-*>]|\d+\.)$/.exec(before.trimStart());
        if (m?.[1] && ref.current) {
          e.preventDefault();
          deleteBeforeCaret(node, offset, before.length);
          applyBlockMarkdown(m[1], ref.current);
          emit();
        }
      }
    }
  }

  function onInput(): void {
    // Inline markdown may rewrite the DOM in place; either way report the new HTML.
    tryInlineMarkdown();
    emit();
  }

  /** Resolve the caret at a drop point (with the current selection as fallback). */
  function insertionRange(x?: number, y?: number): Range | null {
    const root = ref.current;
    if (!root) return null;
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => CaretPosition | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let range: Range | null = null;
    if (x != null && y != null) {
      const pos = doc.caretPositionFromPoint?.(x, y);
      if (pos) {
        range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      } else {
        range = doc.caretRangeFromPoint?.(x, y) ?? null;
      }
    }
    if (!range) {
      const sel = window.getSelection();
      range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    }
    return range && root.contains(range.commonAncestorContainer) ? range : null;
  }

  async function placeImages(files: File[], range: Range | null): Promise<void> {
    if (!onInlineImages || files.length === 0) return;
    const images = await onInlineImages(files);
    if (!images.length || !ref.current) return;
    ref.current.focus();
    const sel = window.getSelection();
    if (range && sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const markup = images
      .map(
        (image) =>
          `<img src="${escapeHtml(image.previewSrc)}" alt="${escapeHtml(image.filename)}" data-maily-upload="${escapeHtml(image.uploadId)}"><br>`,
      )
      .join('');
    exec('insertHTML', markup);
    emit();
  }

  function imageFiles(files: FileList | null): File[] {
    return Array.from(files ?? []).filter((file) => file.type.startsWith('image/'));
  }

  function transferHasImage(transfer: DataTransfer): boolean {
    return (
      Array.from(transfer.items).some(
        (item) => item.kind === 'file' && item.type.startsWith('image/'),
      ) || imageFiles(transfer.files).length > 0
    );
  }

  return (
    <>
      <main className="no-scrollbar min-h-0 flex-1 overflow-y-auto">
        <div className={`${READING_COLUMN} ${PAGE} flex flex-col`}>
          {children}
          <div
            ref={ref}
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-label="Message body"
            aria-multiline="true"
            data-placeholder={placeholder}
            onKeyDown={onKeyDown}
            onInput={onInput}
            onDragOver={(e) => {
              // During dragover, browsers often hide DataTransfer.files until the
              // actual drop; DataTransfer.items still exposes the MIME type.
              if (onInlineImages && transferHasImage(e.dataTransfer)) e.preventDefault();
            }}
            onDrop={(e) => {
              const files = imageFiles(e.dataTransfer.files);
              if (!onInlineImages || files.length === 0) return;
              e.preventDefault();
              void placeImages(files, insertionRange(e.clientX, e.clientY));
            }}
            onPaste={(e) => {
              const files = imageFiles(e.clipboardData.files);
              if (!onInlineImages || files.length === 0) return;
              e.preventDefault();
              void placeImages(files, insertionRange());
            }}
            className={`rich-editor min-h-24 flex-1 bg-transparent text-base leading-relaxed outline-none md:text-[15px] ${className ?? ''}`}
          />
        </div>
      </main>
      <div
        role="group"
        aria-label="Text formatting"
        className={`${READING_COLUMN} flex shrink-0 items-center gap-1 border-t border-border/65 bg-bg px-3 py-1`}
      >
        <ToolbarButton
          label="Bold"
          onClick={() => applyFormat('bold')}
          icon={<BoldIcon className="size-4" />}
        />
        <ToolbarButton
          label="Italic"
          onClick={() => applyFormat('italic')}
          icon={<ItalicIcon className="size-4" />}
        />
        <ToolbarButton
          label="Underline"
          onClick={() => applyFormat('underline')}
          icon={<UnderlineIcon className="size-4" />}
        />
        <ToolbarButton
          label="Bulleted list"
          onClick={() => applyFormat('insertUnorderedList')}
          icon={<ListIcon className="size-4" />}
        />
        <ToolbarButton
          label="Numbered list"
          onClick={() => applyFormat('insertOrderedList')}
          icon={<ListOrderedIcon className="size-4" />}
        />
        <ToolbarButton
          label="Link"
          onClick={openLinkDialog}
          icon={<LinkIcon className="size-4" />}
        />
      </div>
      {linkDraft && (
        <LinkDialog
          draft={linkDraft}
          onChange={setLinkDraft}
          onCancel={() => {
            savedRange.current = null;
            setLinkDraft(null);
          }}
          onConfirm={applyLink}
        />
      )}
    </>
  );
}

/** Modal for composing a link: separate URL and display-text fields. */
function LinkDialog({
  draft,
  onChange,
  onCancel,
  onConfirm,
}: {
  draft: { url: string; text: string };
  onChange: (d: { url: string; text: string }) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4"
      onMouseDown={onCancel}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-border bg-surface p-4 shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="mb-3 text-base font-semibold">Insert link</h2>
        <label className="mb-1 block text-xs text-faint">URL</label>
        <input
          autoFocus
          value={draft.url}
          onChange={(e) => onChange({ ...draft, url: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onConfirm();
            }
          }}
          placeholder="https://example.com"
          className="mb-3 w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none placeholder:text-faint"
        />
        <label className="mb-1 block text-xs text-faint">Display text</label>
        <input
          value={draft.text}
          onChange={(e) => onChange({ ...draft, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onConfirm();
            }
          }}
          placeholder="Link text (defaults to the URL)"
          className="mb-4 w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none placeholder:text-faint"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-full px-4 py-2 text-sm text-faint active:bg-surface-2"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={!draft.url.trim()}
            className="rounded-full bg-accent px-4 py-2 text-sm font-medium text-on-accent active:scale-95 disabled:opacity-40"
          >
            Insert
          </button>
        </div>
      </div>
    </div>
  );
}

function ToolbarButton({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // Keep focus in the editable surface so execCommand targets the selection.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex size-10 items-center justify-center rounded-lg text-muted hover:bg-surface active:bg-accent-soft active:text-accent"
    >
      {icon}
    </button>
  );
}
