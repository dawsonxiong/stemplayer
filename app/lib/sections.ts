import type { AudioEngine } from "./audio/engine";
import type { Analysis, Section, SectionLabel } from "./analysis-schema";
import { beatAt, beatTimes, timeAt } from "./beats";
import { clearLoop, loopBeats } from "./loop";
import { usePlayerStore } from "./store";

const NAMES: Record<SectionLabel, string> = {
  start: "Start",
  intro: "Intro",
  verse: "Verse",
  chorus: "Chorus",
  break: "Break",
  instrumental: "Instrumental",
  outro: "Outro",
  end: "End",
};

/** Within this many seconds of a section's start, "previous" goes to the
 *  section before it rather than back to this one's start. */
const RESTART_GRACE = 2;

/** The song's sections worth jumping between: not the silence at the ends. */
export function playableSections(analysis: Pick<Analysis, "sections"> | null): Section[] {
  return (analysis?.sections ?? []).filter((s) => s.label !== "start" && s.label !== "end");
}

/** The index of the section `time` is in, or -1. */
export function sectionIndexAt(sections: Section[], time: number): number {
  for (let i = sections.length - 1; i >= 0; i--) if (time >= sections[i]!.start) return i;
  return -1;
}

/** "Chorus 2" for the second chorus; "Intro" when there's one. */
export function sectionName(sections: Section[], index: number): string {
  const section = sections[index];
  if (!section) return "";
  const same = sections.filter((s) => s.label === section.label);
  const name = NAMES[section.label];
  return same.length > 1 ? `${name} ${same.indexOf(section) + 1}` : name;
}

/** Where to land for `section`: while playing, its start plus how far into
 *  the bar the music is now, so it carries on in time; stopped, its start. */
export function landingFor(
  beats: Float64Array | null,
  section: Section,
  now: number,
  playing: boolean,
  beatsPerBar: number,
): number {
  if (!beats || !playing) return section.start;
  const into = beatAt(beats, now);
  const phase = ((into % beatsPerBar) + beatsPerBar) % beatsPerBar;
  return timeAt(beats, Math.round(beatAt(beats, section.start)) + phase);
}

function goTo(audioEngine: AudioEngine, section: Section) {
  const store = usePlayerStore.getState();
  const time = landingFor(
    beatTimes(store.analysis),
    section,
    audioEngine.currentTime,
    store.isPlaying,
    store.analysis?.beatsPerBar ?? 4,
  );
  audioEngine.seek(time);
  store.setCurrentTime(time);
}

/** J and ;, or the Section row's arrows: the section before (or the start
 *  of this one, a couple of seconds in) or after. */
export function jumpSection(audioEngine: AudioEngine | null, direction: -1 | 1) {
  if (!audioEngine) return;
  const sections = playableSections(usePlayerStore.getState().analysis);
  if (sections.length === 0) return;
  const at = audioEngine.heardTime;
  const i = sectionIndexAt(sections, at);
  let target: number;
  if (direction === 1) target = i + 1;
  else target = i >= 0 && at - sections[i]!.start > RESTART_GRACE ? i : i - 1;
  const section = sections[Math.max(0, Math.min(sections.length - 1, target))];
  if (section) goTo(audioEngine, section);
}

/** C: the next chorus, round to the first after the last. */
export function jumpChorus(audioEngine: AudioEngine | null) {
  if (!audioEngine) return;
  const sections = playableSections(usePlayerStore.getState().analysis);
  const choruses = sections.filter((s) => s.label === "chorus");
  if (choruses.length === 0) return;
  const at = audioEngine.heardTime;
  goTo(audioEngine, choruses.find((s) => s.start > at + 0.5) ?? choruses[0]!);
}

/** Whether the loop there is is exactly `section`. */
export function loopsSection(loop: { start: number | null; end: number | null }, section: Section) {
  return (
    loop.start !== null &&
    loop.end !== null &&
    Math.abs(loop.start - section.start) < 0.05 &&
    Math.abs(loop.end - section.end) < 0.05
  );
}

/** Double-click on the scrubber, or the Section row's Loop: loops the
 *  section, or clears the loop if it's already that section. */
export function toggleSectionLoop(audioEngine: AudioEngine | null, section: Section | undefined) {
  if (!audioEngine || !section) return;
  const store = usePlayerStore.getState();
  if (loopsSection(store.loop, section)) return clearLoop(audioEngine);
  const beats = beatTimes(store.analysis);
  if (!beats) return;
  const from = Math.round(beatAt(beats, section.start));
  const to = Math.round(beatAt(beats, section.end));
  loopBeats(audioEngine, from, Math.max(1, to - from));
}
