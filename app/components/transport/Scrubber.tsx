import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { usePlayerStore } from "~/lib/store";
import { useAnimationFrame } from "~/hooks/useAnimationFrame";
import { formatTime } from "~/lib/utils/format";
import { overviewLevels } from "~/lib/analysis";
import { seekNear } from "~/lib/seek";
import { OVERVIEW_CURVE, type Analysis } from "~/lib/analysis-schema";
import { playableSections, sectionIndexAt, sectionName, toggleSectionLoop } from "~/lib/sections";

interface ScrubberProps {
  audioEngine: AudioEngine | null;
}

const KEY_STEP_SECONDS = 5;

/** The song's level along its length, as an SVG path mirrored about the
 *  middle of a 0–1000 × 0–100 box. The stems' levels are added as the mix
 *  would add them (their energies), then drawn on the analysis's curve. */
function overviewPath(overview: Analysis["overview"]): string | null {
  const stems = Object.values(overview).map(overviewLevels);
  const n = stems[0]?.length ?? 0;
  if (n === 0) return null;
  const energy = Array.from({ length: n }, (_, i) =>
    stems.reduce((sum, s) => sum + (s[i] ?? 0) ** (2 / OVERVIEW_CURVE), 0),
  );
  // Scaled to the loud end of the song, not its one loudest moment.
  const loud = [...energy].sort((a, b) => a - b)[Math.floor(n * 0.98)] || 1;
  const level = energy.map((e) =>
    // A hairline even in silence, so the track reads as one.
    Math.max(0.04, Math.min(1, e / loud) ** (OVERVIEW_CURVE / 2)),
  );
  const x = (i: number) => ((i + 0.5) / n) * 1000;
  const top = level.map((l, i) => `${x(i).toFixed(1)},${(50 - l * 48).toFixed(1)}`);
  const bottom = level.map((l, i) => `${x(i).toFixed(1)},${(50 + l * 48).toFixed(1)}`).reverse();
  return `M0,50L${top.join("L")}L1000,50L${bottom.join("L")}Z`;
}

export function Scrubber({ audioEngine }: ScrubberProps) {
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const setCurrentTime = usePlayerStore((s) => s.setCurrentTime);
  const setDuration = usePlayerStore((s) => s.setDuration);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const loop = usePlayerStore((s) => s.loop);
  // While it's still separating: how much has arrived, and whether it's
  // waiting for more.
  const live = usePlayerStore((s) => s.live);
  const liveLoaded = usePlayerStore((s) => s.liveLoaded);
  const buffering = usePlayerStore((s) => s.buffering);
  const setLiveLoaded = usePlayerStore((s) => s.setLiveLoaded);
  const overview = usePlayerStore((s) => s.analysis?.overview);
  const path = useMemo(() => (overview ? overviewPath(overview) : null), [overview]);
  const analysis = usePlayerStore((s) => s.analysis);
  const sections = useMemo(() => playableSections(analysis), [analysis]);

  const trackRef = useRef<HTMLDivElement>(null);
  const [isSeeking, setIsSeeking] = useState(false);

  // Sync time from engine
  useAnimationFrame(
    useCallback(() => {
      if (!audioEngine || isSeeking) return;
      setCurrentTime(audioEngine.heardTime);
      setDuration(audioEngine.duration);
    }, [audioEngine, isSeeking, setCurrentTime, setDuration]),
    isPlaying,
  );

  // How much has arrived, while it's still separating, paused or not.
  useEffect(() => {
    if (!audioEngine || !live) return;
    const tick = () => {
      setLiveLoaded(audioEngine.loaded);
      setDuration(audioEngine.duration);
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [audioEngine, live, setDuration, setLiveLoaded]);

  const seekTo = useCallback(
    (time: number) => {
      if (!audioEngine) return;
      const clamped = Math.max(0, Math.min(audioEngine.duration, time));
      audioEngine.seek(clamped);
      setCurrentTime(clamped);
    },
    [audioEngine, setCurrentTime],
  );

  const seekFromPointer = useCallback(
    (clientX: number) => {
      if (!trackRef.current || !audioEngine) return;
      const rect = trackRef.current.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      // On the beat while playing, so a click lands in time.
      seekNear(audioEngine, ratio * audioEngine.duration);
    },
    [audioEngine],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      setIsSeeking(true);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      seekFromPointer(e.clientX);
    },
    [seekFromPointer],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!isSeeking) return;
      seekFromPointer(e.clientX);
    },
    [isSeeking, seekFromPointer],
  );

  const handlePointerUp = useCallback(() => {
    setIsSeeking(false);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const step =
        e.key === "ArrowLeft" || e.key === "ArrowDown"
          ? -KEY_STEP_SECONDS
          : e.key === "ArrowRight" || e.key === "ArrowUp"
            ? KEY_STEP_SECONDS
            : null;
      let target: number | null = step === null ? null : currentTime + step;
      if (e.key === "Home") target = 0;
      if (e.key === "End") target = duration;
      if (target === null) return;
      e.preventDefault();
      // The page-wide arrow shortcut would seek a second time.
      e.stopPropagation();
      seekTo(target);
    },
    [currentTime, duration, seekTo],
  );

  // Double-click loops the section under the pointer.
  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      if (!trackRef.current || !audioEngine || sections.length === 0) return;
      const rect = trackRef.current.getBoundingClientRect();
      const time = ((e.clientX - rect.left) / rect.width) * audioEngine.duration;
      toggleSectionLoop(audioEngine, sections[sectionIndexAt(sections, time)]);
    },
    [audioEngine, sections],
  );

  const pct = (t: number) => (duration > 0 ? (t / duration) * 100 : 0);
  const progress = pct(currentTime);
  const sectionNow = sectionIndexAt(sections, currentTime);

  return (
    // The visible track is 6px; the hit area around it is a comfortable 24px.
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}${sectionNow >= 0 ? `, ${sectionName(sections, sectionNow).toLowerCase()}` : ""}${buffering ? ", buffering" : ""}`}
      aria-busy={buffering}
      className="group touch-target flex h-6 min-w-0 flex-1 cursor-pointer items-center rounded-full select-none"
      style={{ touchAction: "none" }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      onDoubleClick={handleDoubleClick}
    >
      {path ? (
        <div className="relative h-full w-full">
          <svg
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="absolute inset-0 h-full w-full text-line-strong"
          >
            <path d={path} fill="currentColor" />
          </svg>
          {loop.start !== null && (
            <div
              className="absolute inset-y-0 rounded-key bg-cyan-ink/30"
              style={{
                left: `${pct(loop.start)}%`,
                width: loop.end !== null ? `${pct(loop.end - loop.start)}%` : "2px",
              }}
            />
          )}
          {/* What's been played, the same shape in ink */}
          <svg
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            aria-hidden="true"
            className={`absolute inset-0 h-full w-full text-ink ${buffering ? "animate-pulse" : ""}`}
            style={{ clipPath: `inset(0 ${100 - progress}% 0 0)` }}
          >
            <path d={path} fill="currentColor" />
          </svg>
          {/* Each section, named on hover, with a hairline gap where it starts. */}
          {sections.map((section, i) => (
            <span
              key={section.start}
              title={`${sectionName(sections, i)} · ${formatTime(section.start)}`}
              className="absolute inset-y-0"
              style={{
                left: `${pct(section.start)}%`,
                width: `${pct(section.end - section.start)}%`,
              }}
            >
              {i > 0 && <span className="absolute inset-y-0 left-0 w-px bg-raised" />}
            </span>
          ))}
          <div className="absolute inset-y-0 w-px bg-ink" style={{ left: `${progress}%` }} />
        </div>
      ) : (
        <div className="relative h-1.5 w-full rounded-full bg-well">
          {/* What's arrived so far, while the song is still being separated */}
          {live && (
            <div
              className="absolute top-0 left-0 h-full rounded-full bg-line-strong"
              style={{ width: `${Math.min(100, pct(liveLoaded))}%` }}
            />
          )}

          {/* Loop region, or just its in point while the out point is pending */}
          {loop.start !== null && (
            <div
              className="absolute -top-1 -bottom-1 rounded-key bg-cyan-ink/30"
              style={{
                left: `${pct(loop.start)}%`,
                width: loop.end !== null ? `${pct(loop.end - loop.start)}%` : "2px",
              }}
            />
          )}

          {/* Pulses while it waits for more of the song */}
          <div
            className={`absolute top-0 left-0 h-full rounded-full bg-ink ${buffering ? "animate-pulse" : ""}`}
            style={{ width: `${progress}%` }}
          />

          <div
            className="absolute top-1/2 h-3 w-3 -translate-y-1/2 rounded-full bg-ink opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            style={{
              left: `calc(${progress}% - 6px)`,
              opacity: isSeeking ? 1 : undefined,
            }}
          />
        </div>
      )}
    </div>
  );
}
