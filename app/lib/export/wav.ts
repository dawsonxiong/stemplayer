/** 16-bit PCM WAV, with TPDF dither so quiet passages don't turn to grit
 *  when the floats are rounded. */

const BYTES_PER_SAMPLE = 2;
const HEADER_BYTES = 44;

/** A WAV file of `channels` (equal lengths, -1…1) at `sampleRate`. Samples
 *  past full scale are clipped. `random` is for tests. */
export function encodeWav(
  channels: Float32Array[],
  sampleRate: number,
  random: () => number = Math.random,
): Uint8Array<ArrayBuffer> {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const dataBytes = frames * count * BYTES_PER_SAMPLE;
  const out = new Uint8Array(HEADER_BYTES + dataBytes);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * BYTES_PER_SAMPLE, true);
  view.setUint16(32, count * BYTES_PER_SAMPLE, true);
  view.setUint16(34, 8 * BYTES_PER_SAMPLE, true);
  text(36, "data");
  view.setUint32(40, dataBytes, true);

  let at = HEADER_BYTES;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      // Two uniform draws make a triangle of ±1 step.
      const dither = random() - random();
      const scaled = Math.round(channels[c]![i]! * 32767 + dither);
      view.setInt16(at, Math.max(-32768, Math.min(32767, scaled)), true);
      at += BYTES_PER_SAMPLE;
    }
  }
  return out;
}
