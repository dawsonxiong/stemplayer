import { useMemo } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { ControlRow } from "~/components/ui/ControlRow";
import {
  jumpSection,
  loopsSection,
  playableSections,
  sectionIndexAt,
  sectionName,
  toggleSectionLoop,
} from "~/lib/sections";
import { usePlayerStore } from "~/lib/store";

/** The part of the song playing, with the parts either side a tap away and
 *  a loop of this one. Shown once the song's sections are known. */
export function SectionControl({ audioEngine }: { audioEngine: AudioEngine | null }) {
  const analysis = usePlayerStore((s) => s.analysis);
  const sections = useMemo(() => playableSections(analysis), [analysis]);
  const index = usePlayerStore((s) => sectionIndexAt(sections, s.currentTime));
  const looping = usePlayerStore((s) => {
    const section = sections[index];
    return section ? loopsSection(s.loop, section) : false;
  });
  if (sections.length === 0) return null;
  const section = sections[index];

  return (
    <ControlRow label="Section">
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="btn-icon text-body text-ink-muted"
          onClick={() => jumpSection(audioEngine, -1)}
          aria-label="Previous section"
          title="Previous section (J)"
        >
          ‹
        </button>
        <span
          aria-live="polite"
          className="min-w-0 flex-1 truncate text-center text-caption text-ink"
        >
          {section ? sectionName(sections, index) : "Before the music"}
        </span>
        <button
          type="button"
          className="btn-icon text-body text-ink-muted"
          onClick={() => jumpSection(audioEngine, 1)}
          disabled={index >= sections.length - 1}
          aria-label="Next section"
          title="Next section (;)"
        >
          ›
        </button>
        <button
          type="button"
          onClick={() => toggleSectionLoop(audioEngine, section)}
          disabled={!section}
          aria-pressed={looping}
          title="Loop this section (double-click it on the scrubber)"
          className={`shrink-0 rounded-full border border-line px-2.5 py-1 text-caption transition-colors ${looping ? "text-ink inset-ring inset-ring-ink" : "text-ink-muted hover:text-ink"}`}
        >
          Loop it
        </button>
      </div>
    </ControlRow>
  );
}
