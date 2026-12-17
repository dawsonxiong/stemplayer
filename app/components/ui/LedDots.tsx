import { LED_PALETTE } from "~/lib/constants";

/** One cycle of `--animate-pulse` in app.css. */
const PULSE_MS = 1200;
const STEP_MS = PULSE_MS / LED_PALETTE.length;

/** The device's four LED colours pulsing in turn, hub to rim: the app's
 *  loading mark. Negative delays start each dot partway through its cycle,
 *  so the wave is running from the first frame. */
export function LedDots() {
  return (
    <span className="flex gap-2" aria-hidden="true">
      {LED_PALETTE.map((colour, i) => (
        <span
          key={colour}
          className="animate-pulse h-2 w-2 rounded-full"
          style={{
            backgroundColor: colour,
            animationDelay: `${(i - LED_PALETTE.length) * STEP_MS}ms`,
          }}
        />
      ))}
    </span>
  );
}
