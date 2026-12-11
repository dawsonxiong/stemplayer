/** The pitch shifter, after the stems, their effects and the reverb, and
 *  before the master: Signalsmith Stretch in live-input mode.
 *
 *  It isn't in the path until a song is first transposed or kept in pitch:
 *  even at 0 it adds its latency and colours the sound a little, and most
 *  songs are never shifted. Once in, it stays for the session, at 0 when not
 *  shifting, so crossing 0 later doesn't make the audio jump by its latency.
 *  Going in crossfades from the dry path over 30 ms. */
import type { StretchNode } from "signalsmith-stretch";
// The library as shipped, untouched: it builds its worklet from its own
// source with toString(), which bundling breaks. Served as a file, it's
// loaded from there on the page and in the worklet both.
// oxlint-disable-next-line import/default
import stretchUrl from "signalsmith-stretch?url";

const FADE_SECONDS = 0.03;

export class Shifter {
  readonly input: GainNode;
  private dry: GainNode;
  private wet: GainNode;
  private node: StretchNode | null = null;
  private loading: Promise<void> | null = null;
  private semitones = 0;
  /** Seconds the shifter holds audio back, once it's in the path. */
  latency = 0;

  constructor(
    private ctx: AudioContext,
    output: AudioNode,
  ) {
    this.input = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    this.input.connect(this.dry);
    this.dry.connect(output);
    this.wet.connect(output);
  }

  get engaged(): boolean {
    return this.node !== null;
  }

  /** Shifts by `semitones`, taking the shifter into the path the first time
   *  it's anything but 0. */
  set(semitones: number): void {
    this.semitones = semitones;
    if (this.node) {
      void this.node.schedule({ semitones });
      return;
    }
    if (semitones !== 0) void this.engage();
  }

  /** Resolves once it's in the path (or failed to load). */
  ready(): Promise<void> {
    return this.loading ?? Promise.resolve();
  }

  private engage(): Promise<void> {
    this.loading ??= (async () => {
      const { default: SignalsmithStretch } = (await import(
        /* @vite-ignore */ stretchUrl
      )) as typeof import("signalsmith-stretch");
      // Where its worklet loads from, instead of a blob of its source.
      (SignalsmithStretch as unknown as { moduleUrl: string }).moduleUrl = stretchUrl;
      const node = await SignalsmithStretch(this.ctx, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      await node.schedule({ active: true, semitones: this.semitones, formantCompensation: false });
      this.latency = await node.latency();
      this.input.connect(node);
      node.connect(this.wet);
      this.node = node;
      const now = this.ctx.currentTime;
      // Fade over once its first output has had time to come through.
      const at = now + this.latency;
      this.dry.gain.setValueAtTime(1, at);
      this.dry.gain.linearRampToValueAtTime(0, at + FADE_SECONDS);
      this.wet.gain.setValueAtTime(0, at);
      this.wet.gain.linearRampToValueAtTime(1, at + FADE_SECONDS);
    })().catch((err: unknown) => {
      console.warn("Couldn't start the pitch shifter", err);
      this.loading = null;
    });
    return this.loading;
  }
}
