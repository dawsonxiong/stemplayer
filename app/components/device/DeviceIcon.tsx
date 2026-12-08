// The device from above, flat: a tan disc with its four grooves on the
// diagonals and the centre button. public/icon.svg, the tab icon, is the
// same drawing.
const GROOVE_ANGLES = [45, 135, 225, 315];

/** A small flat drawing of the device for the wordmark. */
export function DeviceIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" className={className}>
      <circle cx="20" cy="20" r="18.5" fill="#c9a48f" />
      <g fill="#a8846f">
        {GROOVE_ANGLES.map((angle) => (
          <rect
            key={angle}
            x="18.3"
            y="4.6"
            width="3.4"
            height="9.6"
            rx="1.7"
            transform={`rotate(${angle} 20 20)`}
          />
        ))}
        <circle cx="20" cy="20" r="2.8" />
      </g>
    </svg>
  );
}
