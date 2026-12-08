import { forgetTrack, useHistory, type HistoryEntry } from "~/lib/history";
import { trackDetails } from "~/lib/utils/format";
import { splitArtist } from "~/lib/utils/title";

interface HistoryListProps {
  onOpen: (entry: HistoryEntry) => void;
}

/** Songs this browser already split, reopened without another GPU run. Each
 *  can be removed from the list; the stems themselves expire on their own. */
export function HistoryList({ onOpen }: HistoryListProps) {
  const entries = useHistory();
  if (entries.length === 0) return null;

  const clearAll = () => {
    for (const e of entries) forgetTrack(e.taskId);
  };

  return (
    <section aria-labelledby="history-heading" className="panel-in mt-4 flex w-full flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="history-heading" className="text-caption text-ink-muted">
          Recent songs
        </h2>
        {entries.length > 1 && (
          <button
            type="button"
            onClick={clearAll}
            className="cursor-pointer text-caption text-ink-muted underline-offset-4 hover:text-ink hover:underline"
          >
            Clear
          </button>
        )}
      </div>
      <ul className="flex flex-col">
        {entries.map((entry) => {
          const { artist, title } = splitArtist(entry.title);
          return (
            <li key={entry.taskId} className="group relative border-t border-line first:border-t-0">
              <button
                type="button"
                onClick={() => onOpen(entry)}
                className="-mx-2 flex w-[calc(100%+1rem)] flex-col gap-0.5 rounded-row py-2.5 pr-11 pl-2 text-left transition-colors hover:bg-raised"
              >
                <span className="line-clamp-2 text-body wrap-break-word text-ink">{title}</span>
                <span className="text-caption text-ink-muted tabular-nums">
                  {artist && `${artist} · `}
                  {trackDetails(entry.duration, entry.addedAt)}
                </span>
              </button>
              {/* Always shown on touch; on a mouse, only over its row or when
                  focused, so the list stays quiet. */}
              <button
                type="button"
                onClick={() => forgetTrack(entry.taskId)}
                aria-label={`Remove ${entry.title} from recent songs`}
                title="Remove"
                className="absolute top-1/2 right-0 flex size-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-[opacity,color] hover:bg-well hover:text-ink focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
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
            </li>
          );
        })}
      </ul>
    </section>
  );
}
