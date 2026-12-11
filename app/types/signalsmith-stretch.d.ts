// signalsmith-stretch ships no types; this is the part the shifter uses.
declare module "signalsmith-stretch" {
  export interface StretchNode extends AudioWorkletNode {
    schedule(change: {
      output?: number;
      active?: boolean;
      semitones?: number;
      tonalityHz?: number;
      formantCompensation?: boolean;
    }): Promise<unknown>;
    start(when?: number): Promise<unknown>;
    stop(when?: number): Promise<unknown>;
    /** Seconds, in live-input mode. */
    latency(): Promise<number>;
  }
  export default function SignalsmithStretch(
    context: BaseAudioContext,
    options?: AudioWorkletNodeOptions,
  ): Promise<StretchNode>;
}
