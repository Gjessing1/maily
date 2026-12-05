import { useRef, useState, type RefObject } from 'react';
import { clampRatio, DEFAULT_LIST_RATIO } from '../ui/useListPaneWidth';

/**
 * Drag handle on the line between the message list and the reading pane. It sits over
 * the list's right border (the visible divider stays that 1px border) with a wider,
 * invisible hit area; hovering or dragging lights the line in the accent. Arrow keys
 * nudge it; Home or a double-click restores the default width.
 */
export function PaneDivider({
  frameRef,
  ratio,
  onChange,
  onCommit,
}: {
  /** The flex row holding both panes: the width the ratio is measured against. */
  frameRef: RefObject<HTMLElement | null>;
  ratio: number;
  onChange: (ratio: number) => void;
  onCommit: (ratio: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const latest = useRef(ratio);
  const lastPress = useRef(0);
  latest.current = ratio;

  const ratioAt = (clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return latest.current;
    return clampRatio((clientX - rect.left) / rect.width, rect.width);
  };

  const set = (next: number, commit: boolean) => {
    const width = frameRef.current?.getBoundingClientRect().width ?? 0;
    const value = clampRatio(next, width);
    onChange(value);
    if (commit) onCommit(value);
  };

  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize message list"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(ratio * 100)}
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          // A second press in quick succession is a double-click: restore the default.
          // (Detected here because the drag sheet swallows the native dblclick.)
          if (e.timeStamp - lastPress.current < 400) {
            lastPress.current = 0;
            set(DEFAULT_LIST_RATIO, true);
            return;
          }
          lastPress.current = e.timeStamp;
          setDragging(true);
        }}
        // Touch keeps implicit capture on the handle, so it follows the finger here; a
        // mouse is hit-tested and lands on the sheet below instead.
        onPointerMove={(e) => dragging && onChange(ratioAt(e.clientX))}
        onPointerUp={() => {
          if (!dragging) return;
          onCommit(latest.current);
          setDragging(false);
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 0.05 : 0.01;
          if (e.key === 'ArrowLeft') set(ratio - step, true);
          else if (e.key === 'ArrowRight') set(ratio + step, true);
          else if (e.key === 'Home') set(DEFAULT_LIST_RATIO, true);
          else return;
          e.preventDefault();
        }}
        className="group absolute inset-y-0 -right-1.5 z-20 w-3 cursor-col-resize touch-none outline-none"
      >
        <div
          className={`mx-auto h-full w-0.5 transition-colors ${
            dragging
              ? 'bg-accent/60'
              : 'bg-transparent group-hover:bg-accent/35 group-focus-visible:bg-accent/60'
          }`}
        />
      </div>
      {/* While dragging, a transparent sheet over the whole window keeps the pointer
          events (and the resize cursor) away from the message's iframe and the rows. */}
      {dragging && (
        <div
          className="fixed inset-0 z-50 cursor-col-resize select-none"
          onPointerMove={(e) => onChange(ratioAt(e.clientX))}
          onPointerUp={(e) => {
            const value = ratioAt(e.clientX);
            onChange(value);
            onCommit(value);
            setDragging(false);
          }}
          onPointerCancel={() => {
            onCommit(latest.current);
            setDragging(false);
          }}
        />
      )}
    </>
  );
}
