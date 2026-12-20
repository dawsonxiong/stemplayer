import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { hasChanges, resetAll } from "~/lib/reset";
import { usePlayerStore } from "~/lib/store";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import type { ExportKind, SongExport } from "./SongExport";

const EXPORT_TITLES: Record<ExportKind, string> = {
  mix: "The whole song as you hear it, as a WAV file",
  loop: "One pass of the loop, ready to repeat, as a WAV file",
  stems: "Each stem with its effects, key and speed, as four WAV files in a ZIP",
};

type Item = {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  title?: string;
  /** Shown only where there's a keyboard to use it with. */
  fineOnly?: boolean;
  /** Leaves the menu open, to show what it did. */
  keepOpen?: boolean;
};

/** Everything about the song that isn't playing it, behind one ⋯ button by
 *  its title: rename, export, reset, share, shortcuts, another song. */
export function SongMenu({
  audioEngine,
  exporter,
  onRename,
  onNewTrack,
}: {
  audioEngine: AudioEngine | null;
  exporter: SongExport;
  onRename: () => void;
  onNewTrack: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed" | null>(null);
  const changed = usePlayerStore(hasChanges);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const items = () =>
    Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []).filter(
      (el) => el.offsetParent !== null && !el.disabled,
    );

  // Focus the first item on open; close on a click elsewhere.
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  useEffect(() => {
    if (!copyStatus) return;
    const t = setTimeout(() => setCopyStatus(null), copyStatus === "copied" ? 1500 : 5000);
    return () => clearTimeout(t);
  }, [copyStatus]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const select = (fn: () => void) => () => {
    // Give the dialog a persistent element to return focus to.
    close();
    fn();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => {
      e.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    };
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(list.length - 1);
    else if (e.key === "Tab") close(false);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };

  const exporting = exporter.busy !== null;
  const groups: Item[][] = [
    [
      { label: "Rename", onSelect: onRename },
      {
        label: copyStatus === "copied" ? "Link copied" : "Copy link",
        onSelect: copyLink,
        keepOpen: true,
      },
    ],
    (["mix", "loop", "stems"] as const).map((kind) => ({
      label: `Export ${kind}`,
      onSelect: () => exporter.run(kind),
      disabled: exporting || (kind === "loop" && !exporter.hasLoop),
      title: kind === "loop" && !exporter.hasLoop ? "Set a loop first" : EXPORT_TITLES[kind],
    })),
    [
      {
        label: "Reset everything",
        onSelect: () => resetAll(audioEngine),
        disabled: !changed,
        title: "Every stem at full, effects off, 1× speed, the song's key, no loop",
      },
      { label: "Keyboard shortcuts", onSelect: () => setShortcuts(true), fineOnly: true },
    ],
    [{ label: "Load another song", onSelect: onNewTrack }],
  ];

  return (
    <div ref={root} className="relative" onKeyDown={open ? onKeyDown : undefined}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Song options"
        title="Song options"
        className="btn-icon text-ink-muted hover:text-ink aria-expanded:bg-well aria-expanded:text-ink"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.75" />
          <circle cx="12" cy="12" r="1.75" />
          <circle cx="19" cy="12" r="1.75" />
        </svg>
      </button>

      {open && (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Song options"
          className="absolute top-full right-0 z-30 mt-1 flex w-56 flex-col rounded-panel border border-line-strong bg-page p-1"
        >
          {groups.map((group, g) => (
            <Group key={group[0].label} first={g === 0}>
              {group.map((item) => (
                <button
                  key={item.fineOnly ? "shortcuts" : item.keepOpen ? "copy" : item.label}
                  type="button"
                  role="menuitem"
                  onClick={item.keepOpen ? item.onSelect : select(item.onSelect)}
                  disabled={item.disabled}
                  title={item.title}
                  className={`rounded-row px-3 py-2 text-left text-body text-ink outline-none hover:bg-raised focus-visible:bg-raised disabled:cursor-not-allowed disabled:text-ink-muted disabled:hover:bg-transparent ${item.fineOnly ? "hidden pointer-fine:block" : ""}`}
                >
                  {item.label}
                  {item.keepOpen && copyStatus === "failed" && (
                    <span role="alert" className="block text-caption text-magenta-ink">
                      Couldn’t copy. Copy the URL from your address bar.
                    </span>
                  )}
                </button>
              ))}
            </Group>
          ))}
        </div>
      )}

      <KeyboardShortcuts open={shortcuts} onClose={() => setShortcuts(false)} />
    </div>
  );
}

function Group({ first, children }: { first: boolean; children: ReactNode }) {
  return (
    <div
      role="group"
      className={first ? "flex flex-col" : "mt-1 flex flex-col border-t border-line pt-1"}
    >
      {children}
    </div>
  );
}
