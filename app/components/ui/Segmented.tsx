interface SegmentedProps<T extends string | number> {
  label: string;
  className?: string;
  options: readonly T[];
  /** Null for none of them. */
  value: T | null;
  onChange: (value: T) => void;
  format?: (value: T) => string;
}

/** A row of mutually exclusive choices, such as the effect or the speed. */
export function Segmented<T extends string | number>({
  label,
  className = "",
  options,
  value,
  onChange,
  format = String,
}: SegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`flex rounded-full border border-line bg-page p-0.5 text-caption ${className}`}
    >
      {options.map((option) => {
        const selected = option === value;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={selected}
            onClick={(e) => {
              onChange(option);
              // A click leaves no focus behind, so a shortcut pressed next
              // doesn't ring the button (Chrome shows focus after a key).
              if (e.detail > 0) e.currentTarget.blur();
            }}
            // Adjacent segments share an edge. Only extend the hit area vertically.
            className={`touch-target flex-1 rounded-full px-1.5 py-1 tabular-nums transition-colors pointer-coarse:after:w-full ${selected ? "text-ink inset-ring inset-ring-ink" : "text-ink-muted hover:text-ink"}`}
          >
            {format(option)}
          </button>
        );
      })}
    </div>
  );
}
