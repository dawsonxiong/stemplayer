import { useEffect } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { cycleLoop, resizeLoop, toggleLoop } from "~/lib/loop";
import { jumpBar } from "~/lib/seek";
import { jumpChorus, jumpSection } from "~/lib/sections";
import { stepTranspose, toggleKeepPitch } from "~/lib/pitch";
import { selectFx, toggleEffects } from "~/lib/effects";
import { FX_NAMES } from "~/lib/audio/dsp/steps";
import { FX_KEYS } from "~/components/effects/EffectsPanel";
import { MIX_PRESET_NAMES, applyMixPreset, setPower, stepSpeed, toggleIsolated } from "~/lib/mix";
import { usePlayerStore } from "~/lib/store";
import type { StemName } from "~/lib/constants";

const STEM_KEYS: Record<string, StemName> = {
  "1": "vocals",
  "2": "drums",
  "3": "bass",
  "4": "other",
};

// 5–8: All, Karaoke, Acapella, Rhythm.
const PRESET_KEYS: Record<string, number> = { "5": 0, "6": 1, "7": 2, "8": 3 };

// By physical key, since Shift turns "1" into "!" on most layouts.
const STEM_CODES: Record<string, StemName> = {
  Digit1: "vocals",
  Digit2: "drums",
  Digit3: "bass",
  Digit4: "other",
};

export function useKeyboardShortcuts(audioEngine: AudioEngine | null) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Form controls own their keys; a focused button owns Space and Enter.
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.target instanceof HTMLButtonElement && (e.code === "Space" || e.key === "Enter"))
        return;
      // Cmd/Ctrl/Alt combinations belong to the browser and the OS: Cmd+L is
      // the address bar, Cmd+1 a tab switch, Alt+← back. The exception is
      // [ and ], which many layouts can only type with Option (Mac) or AltGr
      // (Windows reports it as Ctrl+Alt).
      const typedWithAlt = e.key === "[" || e.key === "]";
      if (e.metaKey) return;
      if (e.ctrlKey && !e.altKey) return;
      if (e.altKey && !typedWithAlt) return;

      const store = usePlayerStore.getState();
      if (store.status !== "ready") return;

      // Held keys repeat. Only seeking should keep going; every other
      // shortcut is a toggle that would flip back and forth.
      const seeking = e.key === "ArrowLeft" || e.key === "ArrowRight";
      if (e.repeat && !seeking) return;

      // P — power. Works while off, so it can switch back on.
      if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        setPower(audioEngine, !store.isOn);
        return;
      }

      // Off means inert, like the hardware: no playback, mixing or seeking.
      if (!store.isOn) return;

      // Space — play/pause
      if (e.code === "Space") {
        e.preventDefault();
        if (audioEngine?.isPlaying) {
          audioEngine.pause();
          store.setPlaying(false);
        } else {
          audioEngine?.play();
          store.setPlaying(true);
        }
        return;
      }

      // Shift+1-4 — play a stem on its own, or stop
      if (e.shiftKey && STEM_CODES[e.code]) {
        e.preventDefault();
        toggleIsolated(audioEngine, STEM_CODES[e.code]);
        return;
      }

      // [ and ] — slower, faster
      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        stepSpeed(audioEngine, e.key === "[" ? -1 : 1);
        return;
      }

      // 1-4 — mute/unmute stems
      const stem = STEM_KEYS[e.key];
      if (stem) {
        e.preventDefault();
        const current = store.volumes[stem];
        // Toggle: if audible → mute, if muted → full
        const newVal = current > 0.05 ? 0 : 1;
        store.setVolume(stem, newVal);
        audioEngine?.setVolume(stem, newVal);
        return;
      }

      // 5–8 — mix presets
      const preset = PRESET_KEYS[e.key];
      if (preset !== undefined) {
        e.preventDefault();
        applyMixPreset(audioEngine, MIX_PRESET_NAMES[preset]!);
        return;
      }

      // - and = — down or up a semitone (+ too, which is Shift+= on most layouts)
      if (e.key === "-" || e.key === "=" || e.key === "+") {
        e.preventDefault();
        stepTranspose(e.key === "-" ? -1 : 1);
        return;
      }

      // K — speed changes keep the pitch, or not
      if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        toggleKeepPitch();
        return;
      }

      // , and . — the beat loop half or twice as long
      if (e.key === "," || e.key === ".") {
        e.preventDefault();
        resizeLoop(audioEngine, e.key === "," ? "halve" : "double");
        return;
      }

      // E — effects on or off
      if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        toggleEffects(audioEngine);
        return;
      }

      // Shift+L — a loop by hand: in, out, clear. Before L, which Shift
      // makes "L".
      if (e.shiftKey && e.code === "KeyL") {
        e.preventDefault();
        cycleLoop(audioEngine);
        return;
      }

      // Q W R T Y U — pick an effect for the grooves
      const fxIndex = (FX_KEYS as readonly string[]).indexOf(e.key.toLowerCase());
      if (fxIndex >= 0 && !e.shiftKey) {
        e.preventDefault();
        selectFx(FX_NAMES[fxIndex]!, audioEngine);
        return;
      }

      // J and ; — the section before or after; C — the next chorus
      if (e.key === "j" || e.key === "J" || e.key === ";") {
        e.preventDefault();
        jumpSection(audioEngine, e.key === ";" ? 1 : -1);
        return;
      }
      if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        jumpChorus(audioEngine);
        return;
      }

      // L — a 4-beat loop, or clear
      if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        toggleLoop(audioEngine);
        return;
      }

      // Shift+Left/Right — a bar back or on
      if (audioEngine && seeking && e.shiftKey) {
        e.preventDefault();
        jumpBar(audioEngine, e.key === "ArrowLeft" ? -1 : 1);
        return;
      }

      // Left/Right arrow — seek
      if (audioEngine && seeking) {
        e.preventDefault();
        const step = e.key === "ArrowLeft" ? -5 : 5;
        const time = Math.max(0, Math.min(audioEngine.duration, audioEngine.currentTime + step));
        audioEngine.seek(time);
        store.setCurrentTime(time);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [audioEngine]);
}
