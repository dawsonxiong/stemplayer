import { describe, expect, it } from "vitest";
import { readSavedEffects } from "./useSavedEffects";

describe("readSavedEffects", () => {
  it("keeps valid steps and the picked effect", () => {
    const saved = readSavedEffects(
      JSON.stringify({ fx: { vocals: { echo: 3 }, drums: { filter: -2 } }, fxTarget: "echo" }),
    );
    expect(saved?.fxTarget).toBe("echo");
    expect(saved?.fx.vocals.echo).toBe(3);
    expect(saved?.fx.drums.filter).toBe(-2);
    expect(saved?.fx.bass).toEqual({ filter: 0, echo: 0, gate: 0, crush: 0, pump: 0, reverb: 0 });
  });

  it("clamps steps out of range and drops what isn't a number", () => {
    const saved = readSavedEffects(
      JSON.stringify({ fx: { vocals: { echo: 99, gate: "x" } }, fxTarget: "nope" }),
    );
    expect(saved?.fx.vocals.echo).toBe(7);
    expect(saved?.fx.vocals.gate).toBe(0);
    expect(saved?.fxTarget).toBe("filter");
  });

  it("ignores nothing stored or broken JSON", () => {
    expect(readSavedEffects(null)).toBeNull();
    expect(readSavedEffects("{")).toBeNull();
  });
});
