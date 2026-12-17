import { Fragment, useEffect, useId, useRef } from "react";

// Only the ones worth learning. Speed still has keys ([ ]), but its buttons
// are right beside it. Power has no button:
// on the device it's holding the centre button, and while it's off the page
// offers to turn it on.
const SHORTCUTS: [string, string][] = [
  ["Space", "Play or pause"],
  ["← →", "Seek"],
  ["⇧ ← →", "Back or on a bar"],
  ["J K", "Previous or next section"],
  ["1–4", "Mute a stem"],
  ["⇧ 1–4", "Isolate a stem"],
  ["5–8", "All, karaoke, acapella, rhythm"],
  ["L", "Loop 4 beats"],
  [", .", "Halve or double the loop"],
  ["⇧ L", "Loop by hand"],
  ["− =", "Down or up a semitone"],
  ["[ ]", "Slower or faster"],
  ["E", "Effects mode"],
  ["Q W R T Y U", "Filter, echo, gate, crush, pump, reverb"],
];

/** The keyboard shortcuts, in a dialog the song's menu opens. Touch screens
 *  have no keyboard to use them with, so the menu offers it only where
 *  there's a fine pointer. */
export function KeyboardShortcuts({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      // A click on the backdrop lands on the dialog itself, not its content.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="mx-4 my-auto max-w-lg rounded-panel sm:mx-auto border border-line bg-page p-0 text-ink backdrop:bg-ink/20"
    >
      <div className="flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between gap-4">
          <h2 id={titleId} className="text-body font-medium">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="btn-icon btn-icon-sm -mr-1 text-ink-muted"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-caption">
          {SHORTCUTS.map(([keys, action]) => (
            <Fragment key={action}>
              <dt>
                <kbd className="rounded-key px-1.5 py-0.5 font-sans text-ink inset-ring inset-ring-line">
                  {keys}
                </kbd>
              </dt>
              <dd className="text-ink-muted">{action}</dd>
            </Fragment>
          ))}
        </dl>
      </div>
    </dialog>
  );
}
