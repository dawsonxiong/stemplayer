"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { preload } from "react-dom";
import { Device } from "~/components/device/Device";
import { ColorPicker } from "~/components/device/ColorPicker";
import { DeviceIcon } from "~/components/device/DeviceIcon";
import { LoopLength, KeyControl, MasterVolume } from "~/components/device/MasterVolume";
import { TransportBar } from "~/components/transport/TransportBar";
import { TempoKey } from "~/components/transport/TempoKey";
import { ExportStatus, useSongExport } from "~/components/transport/SongExport";
import { SongMenu } from "~/components/transport/SongMenu";
import { SpeedControl } from "~/components/transport/SpeedControl";
import { SectionControl } from "~/components/transport/SectionControl";
import { setPower } from "~/lib/mix";
import { EffectsPanel } from "~/components/effects/EffectsPanel";
import { UploadZone } from "~/components/upload/UploadZone";
import { ProcessingSteps } from "~/components/upload/ProcessingSteps";
import { HistoryList } from "~/components/upload/HistoryList";
import { useAudioEngine } from "~/hooks/useAudioEngine";
import { LedDots } from "~/components/ui/LedDots";
import { useKeyboardShortcuts } from "~/hooks/useKeyboardShortcuts";
import { usePitch } from "~/hooks/usePitch";
import { useSongAnalysis } from "~/hooks/useSongAnalysis";
import { useSavedEffects } from "~/hooks/useSavedEffects";
import { usePlayerStore, type Source, type Stage } from "~/lib/store";
import { MODEL_URL } from "~/lib/model";
import { trackDetails } from "~/lib/utils/format";
import { splitArtist, swapArtist, titleFromFilename } from "~/lib/utils/title";
import { findTrack, forgetTrack, rememberTrack, renameTrack } from "~/lib/history";
import { parseLink } from "~/lib/links";
import { CLEANER_MODEL } from "~/lib/separation-model";
import { preferredModel } from "~/lib/separation-pref";
import { LiveSession } from "~/lib/audio/live";
import { liveEnabled } from "~/lib/audio/live-support";
import {
  requestLinkTask,
  uploadSong,
  linkWarmup,
  triggerSeparation,
  pollStatus,
  fetchStemUrls,
  TrackNotFoundError,
  UserFacingError,
} from "~/lib/api";

// Said in the product's voice: what happened, then what to do.
const EXPIRED_ERROR = "That song is no longer available. Try a different link or audio file.";
const OPEN_ERROR = "That song didn’t load. Check your connection.";

// A "Try again" button follows these, so they say what happened, not what
// to do about it.
function stageError(stage: Stage): string {
  switch (stage) {
    case "upload":
      return "The upload didn’t finish. Check your connection.";
    case "lookup":
      return "That link couldn’t be read. Check your connection.";
    case "start":
      return "The GPU didn’t start.";
    case "fetch":
      return "The song didn’t download.";
    case "separate":
      return "Separating the stems failed.";
    case "load":
      return "The stems are ready but didn’t load.";
  }
}

// A song split before loads in a second or so, which flashed its steps past
// too fast to read. Each of them stays up at least this long instead, so it's
// clear the song was recognised rather than split again.
const REUSED_FIRST_MS = 800;
const REUSED_LOAD_MS = 1000;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Adds the loaded song to this browser's history. */
function remember(taskId: string) {
  const { trackTitle, duration, trackDate } = usePlayerStore.getState();
  rememberTrack({ taskId, title: trackTitle, duration, addedAt: trackDate ?? Date.now() });
}

/** Reloads and shared links bring a separated track back without a new GPU run. */
function setTrackParam(taskId: string | null) {
  const url = new URL(window.location.href);
  if (taskId) url.searchParams.set("t", taskId);
  else url.searchParams.delete("t");
  window.history.replaceState(null, "", url);
}

export function Home() {
  // Start the model download with the page instead of after three.js has
  // loaded and parsed. Same-origin fetch, so it matches useGLTF's request.
  preload(MODEL_URL, { as: "fetch", crossOrigin: "anonymous" });

  const audioEngine = useAudioEngine();
  const status = usePlayerStore((s) => s.status);
  const trackTitle = usePlayerStore((s) => s.trackTitle);
  const trackDate = usePlayerStore((s) => s.trackDate);
  const duration = usePlayerStore((s) => s.duration);
  const errorMessage = usePlayerStore((s) => s.errorMessage);
  const isOn = usePlayerStore((s) => s.isOn);
  const uploadStage = usePlayerStore((s) => s.stage);
  const matchedVideo = usePlayerStore((s) => s.matchedVideo);
  const finishing = usePlayerStore((s) => s.live);
  const canRetry = usePlayerStore((s) => s.canRetry);
  /** Runs the last split or load again, for the "Try again" button. */
  const retry = useRef<(() => void) | null>(null);
  /** Bumped by every split, load and "Load another song", so a split that's
   *  been left behind, still finishing in the background, keeps quiet. */
  const run = useRef(0);

  const exporter = useSongExport(audioEngine);
  const [renaming, setRenaming] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const device = useRef<HTMLDivElement>(null);
  const loadingPositions = useRef<{ el: HTMLElement; top: number }[]>([]);

  // Start at the centered loading positions before the first ready frame.
  // Only move the title and device, leaving the dock fixed.
  useLayoutEffect(() => {
    const positions = loadingPositions.current;
    loadingPositions.current = [];
    if (status !== "ready") return;
    for (const { el, top } of positions) {
      const dy = top - el.getBoundingClientRect().top;
      if (dy)
        el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
          duration: 220,
          easing: "ease-out",
        });
    }
  }, [status]);

  useKeyboardShortcuts(audioEngine);
  useSongAnalysis(audioEngine);
  usePitch(audioEngine);
  useSavedEffects();

  /** Splits a song from a file or a link, then loads its stems. */
  const split = useCallback(
    async (input: { file: File } | { url: string }) => {
      retry.current = () => void split(input);
      const thisRun = ++run.current;
      const current = () => run.current === thisRun;
      // Play the song while it's still being separated, where it can. Primed
      // in this click: iOS only starts audio in a gesture.
      const live = audioEngine !== null && liveEnabled();
      if (live) audioEngine.prime();
      /** Set once the live stream has started playing, before "ready". */
      let livePlaying = false;
      // The link field only submits links it could read, so there's a provider.
      const source: Source =
        "file" in input ? "file" : (parseLink(input.url)?.provider ?? "youtube");
      // Ticked or not at Split: "Cleaner vocals" (UploadZone).
      const model = preferredModel();
      const store = usePlayerStore.getState();
      store.reset();
      usePlayerStore.setState({
        source,
        cleanerSplit: model === CLEANER_MODEL,
        startingLive: live,
      });
      const warming = () => {
        if (current()) usePlayerStore.setState({ warming: true });
      };
      const filesOnly = () => {
        if (current()) usePlayerStore.setState({ startingLive: false });
      };
      // A link's title comes from its site; until then, the steps stand alone.
      if ("file" in input) store.setTrackTitle(titleFromFilename(input.file.name));
      store.setTrackDate(Date.now());
      let stage: Stage = source === "file" ? "upload" : "lookup";
      let enteredAt = Date.now();
      const enter = (next: Stage) => {
        stage = next;
        enteredAt = Date.now();
        store.setStage(next);
        store.setProcessingProgress(0);
      };
      /** Waits until the current step has been up for `ms`. */
      const holdStep = (ms: number) => pause(Math.max(0, enteredAt + ms - Date.now()));

      /** Plays the song from its live stream once enough of it has arrived,
       *  while `separate` waits for the finished files: whichever comes
       *  first. The files still finish the job either way. */
      const startLive = (taskId: string, started: ReturnType<typeof triggerSeparation>) => {
        if (!live || !audioEngine) return;
        const session = new LiveSession(taskId);
        // A server with live playback off says so: stop asking.
        started.then(
          (res) => {
            if (!res.live) {
              filesOnly();
              session.close();
            }
          },
          () => session.close(),
        );
        audioEngine.loadLive(session, { autoplay: usePlayerStore.getState().isOn }).then(
          () => {
            if (!current() || usePlayerStore.getState().status !== "processing") return;
            livePlaying = true;
            const now = usePlayerStore.getState();
            if (!now.trackTitle && session.header?.title) store.setTrackTitle(session.header.title);
            store.setLive(true);
            store.setDuration(audioEngine.duration);
            store.setStatus("ready");
            store.setStage(null);
            store.setPlaying(audioEngine.isPlaying);
          },
          // The finished files load instead.
          filesOnly,
        );
      };

      const separate = async (taskId: string) => {
        const started = triggerSeparation(taskId, { live, model });
        enter("start");
        store.setStatus("processing");
        startLive(taskId, started);
        await started;

        try {
          return await pollStatus(taskId, (progress) => {
            if (livePlaying) return;
            // The job's first progress report means the GPU is up and working.
            // For a link it then fetches the song, done when it reports 15.
            const now = usePlayerStore.getState().stage;
            if (progress > 0 && now === "start") enter(source === "file" ? "separate" : "fetch");
            if (progress >= 15 && usePlayerStore.getState().stage === "fetch") enter("separate");
            store.setProcessingProgress(progress);
          });
        } catch (err) {
          // A link the job can't fetch can fail before polling sees the GPU
          // report in. The song is the problem, so blame the fetch step.
          const stuck = usePlayerStore.getState().stage === "start";
          if (source !== "file" && err instanceof UserFacingError && stuck) enter("fetch");
          throw err;
        }
      };

      try {
        enter(stage);
        let taskId: string;
        // A fresh split's last status says what to load; a cached one asks.
        let finished: Awaited<ReturnType<typeof separate>> | undefined;
        let reused = false;

        if ("file" in input) {
          store.setStatus("uploading");
          const ticket = await uploadSong(
            input.file,
            model,
            (progress) => store.setProcessingProgress(progress),
            warming,
          );
          taskId = ticket.taskId;
          store.setTaskId(taskId);

          // Split before: its stems are already there, so skip straight to loading.
          if (!ticket.cached) {
            finished = await separate(taskId);
          } else {
            store.setStatus("processing");
            reused = true;
          }
        } else {
          store.setStatus("processing");
          void linkWarmup(input.url, model)?.then((requested) => {
            if (requested && stage === "lookup") warming();
          });
          const ticket = await requestLinkTask(input.url, model);
          if (!current()) return;
          taskId = ticket.taskId;
          store.setTaskId(taskId);
          if ("cached" in ticket) {
            reused = true;
            const title = findTrack(taskId)?.title || ticket.title;
            if (title) store.setTrackTitle(title);
          } else {
            if (ticket.title) store.setTrackTitle(ticket.title);
            finished = await separate(taskId);
          }
        }

        // Split before: swap to its shorter steps at once, then let the first read.
        if (reused) {
          usePlayerStore.setState({ reused: true });
          await holdStep(REUSED_FIRST_MS);
          if (!current()) return;
        }

        if (!current()) return;
        // Already playing from the stream: carry on from the files, unheard.
        if (livePlaying && finished?.load && audioEngine) {
          stage = "load";
          setTrackParam(taskId);
          const load = finished.load;
          if (source !== "file") store.setTrackTitle(load.title);
          store.setMatchedVideo(load.matchedVideo);
          try {
            await audioEngine.completeLive(load);
          } catch (err) {
            console.warn(
              "Couldn't finish the live stream from the files; playing them instead",
              err,
            );
            await audioEngine.handOver(load);
          }
          if (!current()) return;
          store.setLive(false);
          store.setDuration(audioEngine.duration);
          if (load.createdAt) store.setTrackDate(load.createdAt);
          remember(taskId);
          return;
        }
        // The stream lost the race, or never came: the files play instead.
        if (live) audioEngine?.dispose();

        // Set before loading, so a reload retries the load and not the GPU run.
        filesOnly();
        enter("load");
        setTrackParam(taskId);
        const {
          stems,
          gains,
          title,
          createdAt,
          matchedVideo: video,
        } = finished?.load ?? (await fetchStemUrls(taskId));
        if (!current()) return;
        // Keep a file's own name and any local rename of a cached link.
        if (source !== "file" && !(reused && usePlayerStore.getState().trackTitle)) {
          store.setTrackTitle(title);
        }
        store.setMatchedVideo(video);
        await audioEngine?.load(stems, gains);
        if (!current()) return;
        // Known once the stems load; otherwise it only updates during playback.
        store.setDuration(audioEngine?.duration ?? 0);
        // A cached song keeps its original date.
        if (createdAt) store.setTrackDate(createdAt);
        remember(taskId);
        if (reused) {
          await holdStep(REUSED_LOAD_MS);
          if (!current()) return;
        }

        store.setStatus("ready");
        store.setStage(null);
        // Autoplay only if the device was left on while the track separated.
        if (usePlayerStore.getState().isOn) {
          audioEngine?.play();
          store.setPlaying(true);
        }
      } catch (err) {
        if (!current()) return;
        // The message on screen is per stage; this says what actually broke.
        console.error(`Failed at the ${stage} step`, err);
        // A job can fail after its stream started playing: stop it.
        if (live) {
          audioEngine?.dispose();
          store.setLive(false);
          store.setPlaying(false);
          // Its steps were put away when it started; show which one broke.
          if (livePlaying) enter(stage === "load" ? "load" : "separate");
        }
        store.setStatus("error");
        store.setErrorMessage(err instanceof UserFacingError ? err.message : stageError(stage));
        // A song that's too long or private would only fail the same way.
        store.setCanRetry(!(err instanceof UserFacingError) || err.retryable);
      }
    },
    [audioEngine],
  );

  const handleFileSelected = useCallback((file: File) => void split({ file }), [split]);
  const handleLinkSubmitted = useCallback((url: string) => void split({ url }), [split]);

  /** Loads a song that was split before, from a link, a reload or history. */
  const openTrack = useCallback(
    async (taskId: string) => {
      if (!audioEngine) return;
      retry.current = () => void openTrack(taskId);
      const thisRun = ++run.current;
      const store = usePlayerStore.getState();
      store.reset();
      store.setTaskId(taskId);
      // Show this browser's name immediately, including any local rename.
      const knownTitle = findTrack(taskId)?.title;
      if (knownTitle) store.setTrackTitle(knownTitle);
      store.setStatus("processing");
      setTrackParam(taskId);

      try {
        const { stems, gains, title, createdAt, matchedVideo: video } = await fetchStemUrls(taskId);
        if (thisRun !== run.current) return;
        // A new listener gets the song's name with the URLs, before any audio.
        if (!knownTitle) store.setTrackTitle(title);
        await audioEngine.load(stems, gains);
        if (thisRun !== run.current) return;
        store.setDuration(audioEngine.duration);
        store.setMatchedVideo(video);
        store.setTrackDate(createdAt);
        remember(taskId);
        if (matchMedia("(width < 64rem) and (prefers-reduced-motion: no-preference)").matches) {
          loadingPositions.current = [heading.current, device.current]
            .filter((el) => el !== null)
            .map((el) => ({ el, top: el.getBoundingClientRect().top }));
        }
        // No autoplay: the browser wants a gesture before audio starts.
        store.setStatus("ready");
      } catch (err) {
        if (thisRun !== run.current) return;
        console.error("Failed to open the song", err);
        // Only a missing task is gone for good; a dropped connection isn't.
        const expired = err instanceof TrackNotFoundError;
        if (expired) forgetTrack(taskId);
        setTrackParam(null);
        store.reset();
        store.setStatus("error");
        store.setErrorMessage(expired ? EXPIRED_ERROR : OPEN_ERROR);
        store.setCanRetry(!expired);
      }
    },
    [audioEngine],
  );

  useEffect(() => {
    const taskId = new URLSearchParams(window.location.search).get("t");
    if (!taskId || usePlayerStore.getState().status !== "idle") return;
    void openTrack(taskId);
  }, [openTrack]);

  // The first song's request goes through a server that sleeps when idle.
  // Waking it now means it's up by the time a song is picked.
  useEffect(() => {
    void fetch("/api/wake", { method: "POST" }).catch(() => {});
  }, []);

  useEffect(() => {
    document.title =
      trackTitle && status === "ready" ? `${trackTitle} – Stem Player` : "Stem Player";
  }, [trackTitle, status]);

  const handleNewTrack = useCallback(() => {
    setRenaming(false);
    run.current++;
    audioEngine?.dispose();
    usePlayerStore.getState().reset();
    setTrackParam(null);
  }, [audioEngine]);

  const turnOn = useCallback(() => setPower(audioEngine, true), [audioEngine]);

  const busy = status === "uploading" || status === "processing";
  // Reopening a split song is one quick load with no steps to show.
  const reopening = busy && !uploadStage;
  const hasTrack = Boolean(trackTitle) && status !== "idle";
  const showHeading = hasTrack || reopening;
  // Stored as "Artist – Title"; the artist gets its own quieter line.
  const { artist, title: songTitle } = splitArtist(trackTitle);

  // The song's title and details. On phones it sits above the device, so a
  // loaded song's name isn't pushed below the fold by the device and its
  // sliders; on wide screens it heads the controls column. One element,
  // placed by the grid below.
  const trackHeading = hasTrack && (
    // Centred and larger on phones, where it heads the page above the
    // device; left-aligned at the head of the controls on wide screens.
    <div className="relative flex flex-col items-center gap-1.5 text-center lg:items-start lg:text-left">
      {/* Clear of the ⋯ button in the corner: both sides on phones, so the
          title stays centred; the right on wide screens. */}
      {renaming ? (
        <RenameField
          title={trackTitle}
          onDone={(next) => {
            setRenaming(false);
            const { taskId } = usePlayerStore.getState();
            if (!next || next === trackTitle) return;
            usePlayerStore.getState().setTrackTitle(next);
            if (taskId) renameTrack(taskId, next);
          }}
        />
      ) : (
        <>
          <p className="line-clamp-3 px-10 font-display text-headline text-balance wrap-break-word text-ink lg:pr-12 lg:pl-0 lg:text-display">
            {songTitle}
          </p>
          {artist && <p className="line-clamp-1 text-body text-ink-muted">{artist}</p>}
        </>
      )}
      {status === "ready" && !renaming && (
        <div className="absolute top-0 right-0 lg:top-1 lg:-right-2">
          <SongMenu
            audioEngine={audioEngine}
            exporter={exporter}
            onRename={() => setRenaming(true)}
            onNewTrack={handleNewTrack}
          />
        </div>
      )}
      {status === "ready" && (
        <>
          <p className="text-caption text-ink-muted tabular-nums">
            {trackDetails(duration, trackDate)}
            <TempoKey />
          </p>
          {/* Spotify and Apple Music songs are found on YouTube by
              search, so name the video: a wrong match is then obvious. */}
          {matchedVideo && (
            <p className="line-clamp-2 text-caption text-ink-muted">
              Audio from{" "}
              <a
                href={`https://www.youtube.com/watch?v=${matchedVideo.id}`}
                target="_blank"
                rel="noreferrer"
                className="text-ink underline underline-offset-4 hover:text-ink-muted"
              >
                {matchedVideo.title || (
                  <>
                    this <span translate="no">YouTube</span> video
                  </>
                )}
              </a>
            </p>
          )}
          <ExportStatus exporter={exporter} />
        </>
      )}
    </div>
  );

  // The device canvas spills below and beside its box so its shadow can fade out;
  // <main> clips that so it never adds a scrollbar.
  return (
    <main
      className={`relative z-10 flex flex-col overflow-clip items-center px-4 pt-5 sm:pt-6 lg:px-10 lg:pt-8 ${reopening ? "min-h-dvh" : "min-h-screen"} ${status === "ready" ? "transport-dock-space lg:pb-12" : "pb-8 sm:pb-12"}`}
    >
      {/* Past the device's sliders and swatches, straight to the song and
          its controls. Shown only while focused. */}
      <a
        href="#controls"
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-20 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-body focus:text-page"
      >
        Skip to controls
      </a>
      {/* A small mark in the top-left corner on phones, so the song's title
          below is what heads the page; full size on wide screens. */}
      <header className="flex w-full max-w-6xl justify-start">
        {/* The product’s own logotype, set tight in two lowercase lines. */}
        <h1
          translate="no"
          className="relative z-10 font-display text-wordmark-compact text-ink lg:text-wordmark"
        >
          {/* Back to the start. A plain click puts the song away in place, as
              "Load another song" does; a modified one opens a new tab. */}
          <a
            href="/"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              handleNewTrack();
            }}
            className="touch-target flex items-center gap-2.5 rounded-row transition-opacity hover:opacity-75 lg:gap-3"
          >
            <DeviceIcon className="size-8 lg:size-10" />
            {/* "stem" over "player". The space between them isn't drawn in a
                column, but keeps the name two words for screen readers. */}
            <span className="flex flex-col">
              <span>stem</span> <span>player</span>
            </span>
          </a>
        </h1>
      </header>

      {/* Stacked on phones; on wide screens the device takes the left and the
          controls sit beside it, the pair centred in the window. A song's
          title comes first in the source, so on phones it sits above the
          device; on wide screens the grid puts it at the head of the right
          column. The device spans all four rows; the title and controls sit
          in the middle two, and the flexing rows above and below share the
          spare height, so the column is centred on the device, which turns
          about its own centre and so stays level with it however it's
          tilted. When the column is the taller, those rows are empty and
          both start at the top. The grid is only as tall as its content and
          centred by its margins. */}
      <div
        className={`flex w-full flex-1 flex-col items-center lg:my-auto lg:grid lg:max-w-6xl lg:flex-none lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] lg:grid-rows-[1fr_auto_auto_1fr] lg:items-start lg:gap-x-16 ${reopening ? "max-lg:justify-center" : ""}`}
      >
        {showHeading && (
          // Leave room above the dots for one title and artist while a shared
          // link's name is on its way. Longer titles can still wrap.
          <div
            ref={heading}
            className={`relative z-20 mt-10 w-full max-w-sm short-screen:mt-4 lg:col-start-2 lg:row-start-2 lg:mt-0 lg:mb-5 lg:max-w-none ${reopening ? "flex min-h-22 flex-col justify-end gap-4 lg:gap-1.5" : ""}`}
          >
            {trackHeading}
            {reopening && <LoadingStems />}
          </div>
        )}
        {/* While reopening, reserve the desktop sliders and swatches below
            the device and the mixer rows below the title. */}
        <div
          ref={device}
          className={`flex w-full flex-col items-center lg:col-start-1 lg:row-span-4 lg:row-start-1 lg:mt-0 ${showHeading ? "mt-4" : "mt-12"} ${reopening ? "lg:pb-47.5" : ""}`}
        >
          <Device audioEngine={audioEngine} />
          {/* Under the device it recolours, out of the way while the steps show. */}
          {!busy && (
            <div className="relative z-10 mt-8">
              <ColorPicker />
            </div>
          )}
        </div>

        {/* Stacked above the 3D canvas, which overflows down into this space.
            The bottom margin matches the colour picker under the device (mt-8
            plus its 20px row), so it doesn't pull the column's centre below
            the device's. */}
        {/* Keep space for all five mixer rows while the song opens and its
            section and beat analysis arrives. */}
        <div
          id="controls"
          tabIndex={-1}
          className={`relative z-10 mt-8 flex w-full max-w-sm flex-col gap-5 outline-none lg:col-start-2 lg:mt-0 lg:max-w-none lg:row-start-3 ${reopening || status === "ready" ? "lg:min-h-82 lg:mb-13" : busy ? "" : "lg:mb-13"}`}
        >
          {/* With a song, its title heads the column from the grid above. */}
          {showHeading ? null : busy ? (
            <p className="text-center text-body text-ink-muted lg:text-left">Loading your song…</p>
          ) : (
            <h2 className="text-center font-display text-display text-balance text-ink lg:text-left">
              Split any song into vocals, drums, bass and everything else.
            </h2>
          )}

          {status === "ready" && !isOn && (
            <p className="text-center text-body text-ink-muted lg:text-left">
              The device is off. Hold its centre button for a second, or{" "}
              <button
                type="button"
                onClick={turnOn}
                className="text-ink underline underline-offset-4 hover:text-ink-muted"
              >
                turn it on
              </button>
              .
            </p>
          )}

          {status === "ready" && finishing && (
            <p role="status" className="flex items-center gap-2 text-caption text-ink-muted">
              <span
                aria-hidden="true"
                className="animate-pulse size-2 rounded-full bg-led-magenta"
              />
              Finishing separation…
            </p>
          )}
          <TransportBar audioEngine={audioEngine} />
          {/* Plain rows under the transport, lined up on the same label column
              as the effect sliders below. */}
          {status === "ready" && (
            <div className="animate-enter @container flex w-full flex-col gap-3">
              <SectionControl audioEngine={audioEngine} />
              <LoopLength audioEngine={audioEngine} />
              <MasterVolume audioEngine={audioEngine} />
              <SpeedControl audioEngine={audioEngine} />
              <KeyControl />
            </div>
          )}
          <EffectsPanel audioEngine={audioEngine} />
          <ProcessingSteps />

          {status === "error" && errorMessage && (
            <div className="flex flex-col items-center gap-3 text-center lg:items-start lg:text-left">
              <p role="alert" className="text-body text-balance text-magenta-ink">
                {errorMessage}
              </p>
              {/* A failure is a fork: run it again, or go back for another
                  song. The form and history wait behind the second. */}
              <div className="flex flex-wrap items-center justify-center gap-3 lg:justify-start">
                {canRetry && (
                  <button
                    type="button"
                    onClick={() => retry.current?.()}
                    className="btn-primary px-6"
                  >
                    Try again
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleNewTrack}
                  className={canRetry ? "btn-secondary" : "btn-primary px-6"}
                >
                  Choose another song
                </button>
              </div>
            </div>
          )}

          <UploadZone
            onFileSelected={handleFileSelected}
            onLinkSubmitted={handleLinkSubmitted}
            onOpenTrack={openTrack}
          />
          {status === "idle" && <HistoryList onOpen={(entry) => void openTrack(entry.taskId)} />}
        </div>
      </div>
    </main>
  );
}

/** The artist and title share one field. Leaving the form saves the edit. */
function RenameField({ title, onDone }: { title: string; onDone: (next: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const [swappable, setSwappable] = useState(() => swapArtist(title) !== null);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };
  const save = () => finish(input.current?.value.trim() || null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  return (
    <form
      className="w-full"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
    >
      <input
        ref={input}
        defaultValue={title}
        aria-label="Song name"
        maxLength={200}
        onChange={(e) => setSwappable(swapArtist(e.currentTarget.value) !== null)}
        className="w-full rounded-row border border-line-strong bg-transparent px-2 py-1 text-center font-display text-headline text-ink outline-none focus:border-ink lg:-ml-2 lg:text-left lg:text-display"
      />
      <div
        className="mt-1.5 flex flex-wrap items-center justify-end gap-x-4 text-caption text-ink-muted"
        // Keep focus in the field until a tap on Save, Cancel or Swap runs.
        onPointerDown={(e) => e.preventDefault()}
      >
        {swappable && (
          <button
            type="button"
            onClick={() => {
              const field = input.current;
              const swapped = field && swapArtist(field.value);
              if (!field || !swapped) return;
              field.value = swapped;
              field.focus();
              // From the start, where the artist now is, not scrolled to the end.
              field.setSelectionRange(0, 0);
              field.scrollLeft = 0;
            }}
            className="touch-target mr-auto text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink"
          >
            Swap artist and title
          </button>
        )}
        <button type="button" onClick={() => finish(null)} className="touch-target hover:text-ink">
          Cancel
        </button>
        <button type="submit" className="btn-primary px-4 py-1.5 pointer-coarse:min-h-11">
          Save
        </button>
      </div>
    </form>
  );
}

/** A reopened song's one quick load, in the device loader's LED dots. */
function LoadingStems() {
  return (
    <p
      role="status"
      className="flex items-center justify-center gap-3 text-caption text-ink-muted lg:justify-start"
    >
      <LedDots />
      Loading stems…
    </p>
  );
}
