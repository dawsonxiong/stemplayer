import {
  Canvas,
  events as pointerEvents,
  useFrame,
  useThree,
  type RootState,
  type ThreeEvent,
} from "@react-three/fiber";
import { OrbitControls, ContactShadows, PerformanceMonitor, useGLTF } from "@react-three/drei";
import { useReducedMotion } from "framer-motion";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { LED_PALETTE, type DeviceColor, type StemName } from "~/lib/constants";
import { fxLeds } from "~/lib/audio/dsp/steps";
import { usePlayerStore } from "~/lib/store";
import { MODEL_URL } from "~/lib/model";
import { SCENE_CEILING, SCENE_FLOOR, SCENE_HEIGHT } from "./frame";

useGLTF.preload(MODEL_URL);

// Device half-height after the asset pipeline centres it on the origin.
const HALF_H = 0.472;
const FOV = 28;
const CAMERA_START: [number, number, number] = [0, 3.35, 2.9];
const MAX_DISTANCE = 7;
const START_DISTANCE = Math.hypot(...CAMERA_START);
// Zooming in stops short of filling the frame, and never comes closer than
// this to the device: any nearer and it just fills the page.
const MIN_DISTANCE = START_DISTANCE * 0.85;
const ZOOM_HEADROOM = 1.25;

// The shader derives an arm index from atan(x, z): 0 = -Z, 1 = -X, 2 = +Z,
// 3 = +X. This maps each of those grooves to a stem.
const ARM_ORDER: StemName[] = ["bass", "other", "vocals", "drums"];

// The span of each groove the four LEDs share, one equal cell each. Their
// centres, 0.381 to 0.719 from the middle and 0.113 apart, are the LED
// positions in STEM's own model of the device (stem1.mesh in Stem Desktop),
// scaled from its 2.010 width to this model's 1.993.
const LED_R_MIN = 0.325;
const LED_R_MAX = 0.775;

// The GLB ships one baked-in tan body map, so every colourway is a multiplier
// on it. These are LINEAR (Color.setRGB works in the linear working space),
// solved against the map's linear value so the tan source's warm cast cancels
// out — bao needs ~3x on blue just to reach neutral. Tuned against the product
// page's rotate posters.
interface Colorway {
  tint: [number, number, number];
  roughness: number;
  /** Refraction, so clear is genuinely see-through rather than grey paint. */
  transmission: number;
  thickness: number;
  clearcoat: number;
  /** Beer-Lambert tint of the light passing through — this is what makes it
   *  read as smoked rather than as clean glass. */
  attenuation: string;
  attenuationDistance: number;
  /** How far LED light spreads through the shell. A translucent skin carries
   *  the glow well past the groove; opaque silicone keeps it tight. */
  ledDiffuse: number;
}

const COLORWAYS: Record<DeviceColor, Colorway> = {
  tan: {
    // Matched to the official turntable video, face-on: the shell renders
    // #a38678 against the real #a38779.
    tint: [0.63, 0.66, 0.81],
    roughness: 0.62,
    transmission: 0,
    thickness: 0,
    clearcoat: 0,
    attenuation: "#ffffff",
    attenuationDistance: Infinity,
    ledDiffuse: 1,
  },
  bao: {
    // A neutral light grey, not warm: renders #d0d0cf against the real #d1d1d1.
    tint: [1.4, 2.35, 3.5],
    roughness: 0.58,
    transmission: 0,
    thickness: 0,
    clearcoat: 0,
    attenuation: "#ffffff",
    attenuationDistance: Infinity,
    ledDiffuse: 1,
  },
  clear: {
    // The real Clear is a light, slightly green-grey frosted silicone: the
    // board, the channel under each LED strip and the ring round the button
    // show through faintly. Matched to the official in-hand photo on a light
    // page: the shell renders #c1c7c2 against the real #c3c8c3.
    tint: [1.75, 3.25, 4.5],
    // Lower and it reads as polished chrome; higher and the parts blur away.
    roughness: 0.45,
    transmission: 0.45,
    thickness: 0.6,
    clearcoat: 0.2,
    attenuation: "#D9DBDE",
    attenuationDistance: 2.2,
    ledDiffuse: 1.3,
  },
};

function applyColorway(mat: THREE.MeshPhysicalMaterial, color: DeviceColor) {
  const cw = COLORWAYS[color];
  mat.color.setRGB(cw.tint[0], cw.tint[1], cw.tint[2]);
  mat.roughness = cw.roughness;
  mat.transmission = cw.transmission;
  mat.thickness = cw.thickness;
  mat.clearcoat = cw.clearcoat;
  mat.attenuationColor.set(cw.attenuation);
  mat.attenuationDistance = cw.attenuationDistance;
  mat.sheenColor.set(cw.transmission > 0 ? "#f2f6ff" : "#fff1e6");
  // Read by the LED shader as a uniform, so it changes without a recompile.
  ((mat.userData.ledDiffuse ??= { value: 1 }) as { value: number }).value = cw.ledDiffuse;
  // Transmission renders in its own pass and needs no blending. Marking it
  // transparent alpha-blended the internals through the shell, sharp and
  // unblurred, which read as glass rather than frosted silicone.
  mat.transparent = false;
  // Toggling transmission changes the shader defines.
  mat.needsUpdate = true;
}

const INTERIOR_NAME = "ClearInterior";

/** What Clear's shell shows through, as the real one does: the GLB has only
 *  the shell, port parts and speaker, so this stands in for the rest. A dark
 *  board with a few chips, a frosted channel under each LED strip (the
 *  lighter cross on the real device), a ring round the centre button and a
 *  battery below. Shell-local units with the shell's centre at the origin;
 *  the shell is a lens 0.472 thick at the centre, 0.365 at r=0.7 and 0.32 at
 *  r=0.8 (half-heights), so each part keeps clear of the wall there. */
function buildClearInterior(): THREE.Group {
  const group = new THREE.Group();
  group.name = INTERIOR_NAME;

  const board = new THREE.MeshStandardMaterial({
    color: "#4a4d51",
    roughness: 0.55,
    metalness: 0.2,
  });
  const chip = new THREE.MeshStandardMaterial({ color: "#202123", roughness: 0.4, metalness: 0.1 });
  // Unlit: the LEDs on the shell already glow over them, and a glow of their
  // own made them read as floating under the groove.
  const guide = new THREE.MeshStandardMaterial({ color: "#ecebe6", roughness: 0.85 });
  const ring = new THREE.MeshStandardMaterial({ color: "#1e1f21", roughness: 0.5 });
  const cell = new THREE.MeshStandardMaterial({
    color: "#a7a9ac",
    roughness: 0.35,
    metalness: 0.6,
  });

  const add = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    place: (m: THREE.Mesh) => void,
  ) => {
    const mesh = new THREE.Mesh(geometry, material);
    place(mesh);
    // Never the target of a drag: the shell in front of it is.
    mesh.raycast = () => {};
    group.add(mesh);
  };

  add(new THREE.CylinderGeometry(0.78, 0.78, 0.024, 64), board, (m) => m.position.set(0, 0.16, 0));

  // Chips sit between the arms, where the board shows through clearest.
  const chips: [number, number, number, number][] = [
    // angle, radius, width, depth
    [Math.PI / 4, 0.46, 0.25, 0.18],
    [(3 * Math.PI) / 4, 0.5, 0.15, 0.15],
    [(5 * Math.PI) / 4, 0.44, 0.21, 0.14],
    [(7 * Math.PI) / 4, 0.52, 0.12, 0.21],
  ];
  for (const [angle, r, w, d] of chips) {
    add(new THREE.BoxGeometry(w, 0.02, d), chip, (m) => {
      m.position.set(Math.cos(angle) * r, 0.182, Math.sin(angle) * r);
      m.rotation.y = -angle;
    });
  }

  // One small LED package on the board under each light, as on the real
  // device. A strip close under the valley floor refracted through it into
  // bright bars; down on the board, the shell blurs them into the glow.
  const led = new THREE.BoxGeometry(0.034, 0.01, 0.034);
  for (let arm = 0; arm < 4; arm++) {
    const angle = (arm * Math.PI) / 2;
    for (let i = 0; i < 4; i++) {
      const r = LED_R_MIN + ((i + 0.5) / 4) * (LED_R_MAX - LED_R_MIN);
      add(led, guide, (m) => {
        m.position.set(Math.cos(angle) * r, 0.177, Math.sin(angle) * r);
        m.rotation.y = -angle;
      });
    }
  }

  add(new THREE.TorusGeometry(0.135, 0.016, 12, 48), ring, (m) => {
    m.position.y = 0.4;
    m.rotation.x = Math.PI / 2;
  });
  add(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 24), ring, (m) => (m.position.y = 0.4));

  add(new THREE.BoxGeometry(0.95, 0.07, 0.62), cell, (m) => (m.position.y = -0.06));

  return group;
}

// Centre button edge sits at r=0.12 (dense vertex ring); padded for touch.
const BUTTON_HIT_R = 0.16;
// The valley is 0.159 either side of its centre line, but its outer part is
// barely below the dome; this is the part a finger lands in.
const GROOVE_HIT_W = 0.11;

interface Props {
  volumes: Record<StemName, number>;
  amplitudes: Record<StemName, number>;
  onStemVolume?: (stem: StemName, value: number) => void;
  onTogglePlay?: () => void;
  onVolumeStep?: (delta: number) => void;
  onTogglePower?: () => void;
  /** A groove's rim is being held (true) or let go (false). */
  onHoldStem?: (stem: StemName, held: boolean) => void;
  /** The GPU dropped the context; the page swaps in a static device. */
  onContextLost?: () => void;
  /** The model has drawn a frame, so the loader can hand over. */
  onReady?: () => void;
}

// The side rocker's pad, measured off the mesh's raised surface: a capsule
// from 37° to 74° around the rim (atan2(x, z) angles) and ±0.075 either side
// of the equator. The hit area is that capsule plus a hair of slack, so a
// press just outside the moulded outline doesn't count. The side follows
// STEM's own model (scripts/model/side-layout.py): the next/prev pad before
// it, from -6° to 32°, and the power pad after it, about 90°, are moulded but
// not controls here; power lives on the centre button.
const ROCKER_DEG: [number, number] = [37, 74];
const ROCKER_HALF_H = 0.075;
const ROCKER_SLACK = 0.008;
// Split between the two halves, midway between the "−" (~40°) and "+" (~68°).
const ROCKER_SPLIT_DEG = 54;

// The real device powers on/off by holding the top button for a couple of
// seconds; a short press is play/pause.
const POWER_HOLD_MS = 1000;

// Holding a groove's outer end plays that stem alone, as on the device.
const ISOLATE_FROM = 0.8;
const ISOLATE_HOLD_MS = 350;

interface DragState {
  mode: "none" | "button" | "groove" | "volume";
  stem: StemName | null;
  delta: number;
  sx: number;
  sy: number;
  t0: number;
  firedHold: boolean;
  /** The held stem is playing alone and must be released on let-go. */
  isolating: boolean;
}

// A fresh object each time: timers write to the current drag state.
const idle = (): DragState => ({
  mode: "none",
  stem: null,
  delta: 0,
  sx: 0,
  sy: 0,
  t0: 0,
  firedHold: false,
  isolating: false,
});

type Zone =
  | { kind: "button" }
  | { kind: "volume"; delta: number }
  | { kind: "groove"; stem: StemName; value: number };

/** Which control a point on the device surface belongs to. Mirrors the shader's
 *  arm maths so the hit regions line up with the lit LEDs exactly. */
function zoneAt(p: THREE.Vector3): Zone | null {
  const rXZ = Math.hypot(p.x, p.z);

  // Side rocker first — it straddles the equator, so it must be tested before
  // the top-face gate below.
  if (rXZ > 0.88 && Math.abs(p.y) < ROCKER_HALF_H + ROCKER_SLACK) {
    const deg = (Math.atan2(p.x, p.z) * 180) / Math.PI;
    // Distance to the capsule, measured along the rim surface: arc length
    // around, height up. Its round ends are centred one half-height in.
    const arc = (deg * Math.PI * rXZ) / 180;
    const start = (ROCKER_DEG[0] * Math.PI * rXZ) / 180 + ROCKER_HALF_H;
    const end = (ROCKER_DEG[1] * Math.PI * rXZ) / 180 - ROCKER_HALF_H;
    const along = arc - Math.min(end, Math.max(start, arc));
    if (Math.hypot(along, p.y) <= ROCKER_HALF_H + ROCKER_SLACK) {
      return { kind: "volume", delta: deg < ROCKER_SPLIT_DEG ? -0.1 : 0.1 };
    }
  }

  if (p.y <= 0) return null; // underside

  const r = rXZ;
  if (r < BUTTON_HIT_R) return { kind: "button" };

  const ang = Math.atan2(p.x, p.z) / (2 * Math.PI) + 0.5;
  const armF = ((Math.floor(ang * 4 + 0.5) % 4) + 4) % 4;
  const theta = (armF / 4 - 0.5) * 2 * Math.PI;
  const ax = Math.sin(theta);
  const az = Math.cos(theta);
  const along = p.x * ax + p.z * az;
  const perp = Math.hypot(p.x - ax * along, p.z - az * along);

  if (perp > GROOVE_HIT_W) return null;
  if (along < LED_R_MIN - 0.06 || along > LED_R_MAX + 0.06) return null;

  const value = Math.min(1, Math.max(0, (along - LED_R_MIN) / (LED_R_MAX - LED_R_MIN)));
  return { kind: "groove", stem: ARM_ORDER[armF], value };
}

// The canvas runs this far past the scene's layout box, below the device.
// That extra strip is where the fade happens, so at rest the fade only ever
// covers the ground shadow and never the device itself. <ExtendedFrame> keeps
// the camera framed on the original box, so the device doesn't move.
const EXTEND = 0.35;
// The canvas also runs this far past the box on each side, a fraction of the
// box's width. Tilted and zoomed in, the ground shadow spreads wider than the
// device, and a canvas as wide as the box cut it off in two straight lines.
// The strips fade out, and take no pointer events: those go to the box.
const SIDE = 0.12;

/** Eased fade between two points of the canvas height, as mask stops. A
 *  linear ramp has an abrupt start and end, and the eye reads both as faint
 *  lines; cosine easing has zero slope at both ends, so there's no edge. */
function easedFade(from: number, to: number) {
  return Array.from({ length: 13 }, (_, i) => {
    const t = i / 12;
    const alpha = (1 + Math.cos(Math.PI * t)) / 2;
    return `rgba(0,0,0,${alpha.toFixed(3)}) ${(from + (to - from) * t).toFixed(1)}%`;
  });
}

const BOTTOM_FROM = 100 / (1 + EXTEND) - 2;
// Bottom: fade out across the extra strip. Top: a short fade so a zoomed-in
// device meets the heading softly instead of in a hard straight cut.
const EDGE_FADE = `linear-gradient(to bottom, ${[
  ...easedFade(6, 0).reverse(),
  ...easedFade(BOTTOM_FROM, 100),
].join(", ")})`;
// Sides: fade out across each strip, fully drawn from the box's edge inwards,
// so the device (held short of that edge by <FitZoom>) is never faded.
const SIDE_IN = (100 * SIDE) / (1 + 2 * SIDE);
const SIDE_FADE = `linear-gradient(to right, ${[
  ...easedFade(SIDE_IN, 0).reverse(),
  ...easedFade(100 - SIDE_IN, 100),
].join(", ")})`;
const CANVAS_MASK = `${EDGE_FADE}, ${SIDE_FADE}`;

/** R3F's pointer events, placed against the canvas rather than the element
 *  that receives them: the canvas is wider than the box it listens on. */
function canvasPointerEvents(store: Parameters<typeof pointerEvents>[0]) {
  return {
    ...pointerEvents(store),
    compute(event: { clientX: number; clientY: number }, state: RootState) {
      const r = state.gl.domElement.getBoundingClientRect();
      state.pointer.set(
        ((event.clientX - r.left) / r.width) * 2 - 1,
        -((event.clientY - r.top) / r.height) * 2 + 1,
      );
      state.raycaster.setFromCamera(state.pointer, state.camera);
    },
  };
}

export default function DeviceCanvas({
  volumes,
  amplitudes,
  onStemVolume,
  onTogglePlay,
  onVolumeStep,
  onTogglePower,
  onHoldStem,
  onContextLost,
  onReady,
}: Props) {
  const reduceMotion = useReducedMotion();
  const [userOrbiting, setUserOrbiting] = useState(false);
  const resumeTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (resumeTimer.current) clearTimeout(resumeTimer.current);
    },
    [],
  );
  // R3F deliberately destroys the context 500 ms after unmount, which fires
  // the same event as a GPU failure. Only a loss while mounted is real;
  // otherwise a remount (a hot reload in dev) would stick on the fallback.
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  // Rendering stops while the device is scrolled out of view: on a phone the
  // controls below it fill the screen, and the auto-rotate kept the GPU busy
  // for nothing.
  const box = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Sharpest on high-density screens, stepping down to 1× when a GPU can't
  // hold the frame rate, and back up when it recovers.
  const [maxDpr, setMaxDpr] = useState(2);

  return (
    // The ground shadow darkens the transparent canvas, so a hard canvas edge
    // shows as a seam against the page. The canvas overflows its box
    // downwards and to both sides, and fades out in that overflow. Below, it
    // sits under the controls that follow it (they stack above); at the
    // sides it takes no pointer events. Either way the overflow never
    // blocks anything.
    <div
      ref={box}
      className="device-touch relative z-0 w-full"
      style={{
        // Starts above the scene's box, so the box begins at the ceiling.
        height: `calc(${SCENE_HEIGHT} * ${1 + EXTEND})`,
        marginTop: `calc(${SCENE_HEIGHT} * ${-SCENE_CEILING})`,
      }}
    >
      <div
        className="pointer-events-none absolute inset-y-0"
        style={{
          left: `${-100 * SIDE}%`,
          right: `${-100 * SIDE}%`,
          maskImage: CANVAS_MASK,
          WebkitMaskImage: CANVAS_MASK,
          maskComposite: "intersect",
          WebkitMaskComposite: "source-in",
        }}
      >
        <Canvas
          eventSource={box}
          events={canvasPointerEvents}
          camera={{ position: CAMERA_START, fov: FOV }}
          dpr={[1, maxDpr]}
          frameloop={onScreen ? "always" : "never"}
          // No shadow map: the ground shadow is <ContactShadows>, and self-
          // shadowing only added acne lines along the groove lips (plus a 2048²
          // depth texture, ~16 MB of GPU memory).
          gl={{
            antialias: true,
            alpha: true,
            powerPreference: "high-performance",
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.25,
          }}
          style={{ background: "transparent" }}
          aria-label="3D Stem Player. Drag a groove to set a stem's level, tap the centre button to play or pause, hold it to turn the device off."
          role="img"
          onCreated={({ gl }) => {
            // Only Clear uses transmission, and its frosting blurs what's behind
            // it anyway, so half resolution looks the same at a quarter of the
            // fill cost.
            gl.transmissionResolutionScale = 0.5;
            gl.domElement.addEventListener(
              "webglcontextlost",
              () => {
                if (!unmounted.current) onContextLost?.();
              },
              { once: true },
            );
          }}
        >
          {/* Hemisphere light stands in for the studio environment drei's
            <Environment> would have given us — soft sky-to-ground gradient,
            no PMREM pass, no GPU crash. */}
          <hemisphereLight args={["#FFF7EE", "#C4B9A4", 1.3]} />
          <directionalLight position={[1.5, 4, 2.5]} intensity={1.0} color="#FFFAF3" />
          <directionalLight position={[-3.5, 1.5, 1]} intensity={0.35} color="#EFE6DA" />
          <directionalLight position={[0, 1.2, -4]} intensity={0.7} color="#FFF3E4" />
          {/* Soft bounce so the moulded underside text stays readable when the
            camera orbits below. */}
          <directionalLight position={[0, -4, 1.5]} intensity={0.45} color="#F3E7D8" />

          <Device
            volumes={volumes}
            amplitudes={amplitudes}
            onStemVolume={onStemVolume}
            onTogglePlay={onTogglePlay}
            onVolumeStep={onVolumeStep}
            onTogglePower={onTogglePower}
            onHoldStem={onHoldStem}
          />

          <PerformanceMonitor
            onDecline={() => setMaxDpr((d) => Math.max(1, d - 0.5))}
            onIncline={() => setMaxDpr((d) => Math.min(2, d + 0.5))}
            flipflops={3}
            onFallback={() => setMaxDpr(1)}
          />
          <GroundShadow />
          <ReadySignal onReady={onReady} />
          <ExtendedFrame />
          <FitZoom />

          <OrbitControls
            makeDefault
            enablePan={false}
            // Zoom limits are set by <FitZoom>, which sizes them to the frame.
            enableZoom
            minPolarAngle={0.1}
            maxPolarAngle={Math.PI - 0.1}
            autoRotate={!reduceMotion && !userOrbiting}
            autoRotateSpeed={0.3}
            // Close to the pointer, with a short glide after release. Lower
            // damping made the model trail the finger and coast for ~1 s.
            dampingFactor={0.15}
            rotateSpeed={0.85}
            onStart={() => {
              if (resumeTimer.current) clearTimeout(resumeTimer.current);
              setUserOrbiting(true);
            }}
            // Auto-rotate waits a moment before taking back over, so it doesn't
            // tug the view away the instant you let go.
            onEnd={() => {
              resumeTimer.current = window.setTimeout(() => setUserOrbiting(false), 3000);
            }}
          />
        </Canvas>
      </div>
    </div>
  );
}

/** Frames the camera on the scene's layout box and lets the extra strips below
 *  and at the sides continue the same projection, so the canvas can grow without the device
 *  moving or shrinking. R3F would reset the aspect on resize, hence manual. */
function ExtendedFrame() {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera & { manual?: boolean };
  const size = useThree((s) => s.size);

  useLayoutEffect(() => {
    const frameHeight = size.height / (1 + EXTEND);
    const frameWidth = size.width / (1 + 2 * SIDE);
    camera.manual = true;
    camera.aspect = frameWidth / frameHeight;
    camera.setViewOffset(frameWidth, frameHeight, -SIDE * frameWidth, 0, size.width, size.height);
    camera.updateProjectionMatrix();
  }, [camera, size]);

  return null;
}

// The device's outline for fitting it in frame: its widest radius at a few
// heights, measured off the mesh. It's a pebble, so a plain cylinder would
// claim room under the rounded edges that the device never fills.
const PROFILE: [y: number, r: number][] = [
  [0, 0.997],
  [0.142, 0.976],
  [0.236, 0.912],
  [0.33, 0.791],
  [0.425, 0.555],
  [HALF_H, 0.3],
];
const RIM = PROFILE.flatMap(([y, r]) =>
  (y === 0 ? [0] : [y, -y]).flatMap((height) =>
    Array.from({ length: 16 }, (_, i) => {
      const a = (i * Math.PI) / 8;
      return new THREE.Vector3(Math.cos(a) * r, height, Math.sin(a) * r);
    }),
  ),
);
// How far into the canvas the rim may reach, in clip space: the sides short
// of the box's edge, top and bottom at the scene's ceiling and floor. Clip
// space spans the whole canvas, side strips included.
const FIT_X = 0.94 / (1 + 2 * SIDE);
const FIT_TOP = 1 - (2 * SCENE_CEILING) / (1 + EXTEND);
const FIT_BOTTOM = 1 - (2 * SCENE_FLOOR) / (1 + EXTEND);

/** Stops zoom where the device would run past the edge of the frame, so it is
 *  never cut off. Worked out from the current angle each frame, since a puck
 *  seen from above needs far more room than one seen side-on.
 *
 *  An angle that needs more room pushes the camera back. The distance the
 *  viewer chose is remembered, so turning back to a roomier angle brings the
 *  camera in again rather than leaving the device small. */
function FitZoom() {
  const controls = useThree((s) => s.controls) as {
    minDistance: number;
    maxDistance: number;
    target: THREE.Vector3;
  } | null;
  const probe = useMemo(() => new THREE.PerspectiveCamera(), []);
  const point = useMemo(() => new THREE.Vector3(), []);
  const dir = useMemo(() => new THREE.Vector3(), []);
  // The viewer's own distance, and the limit as of the last frame.
  const wanted = useRef(START_DISTANCE);
  const lastMin = useRef(0);

  // After the controls' own update (drei runs it at priority -1), so the
  // distance read here is what they settled on this frame.
  useFrame(({ camera }) => {
    if (!controls) return;
    const distance = camera.position.distanceTo(controls.target);
    // Held at the limit means the frame chose this distance, not the viewer.
    // Anywhere else, the viewer's wheel or pinch put it there.
    if (Math.abs(distance - lastMin.current) > 1e-3) wanted.current = distance;

    probe.projectionMatrix.copy(camera.projectionMatrix);
    dir.copy(camera.position).sub(controls.target).normalize();

    const fits = (at: number) => {
      probe.position.copy(controls.target).addScaledVector(dir, at);
      probe.lookAt(controls.target);
      probe.updateMatrixWorld();
      return RIM.every((p) => {
        point.copy(p).project(probe);
        return Math.abs(point.x) <= FIT_X && point.y <= FIT_TOP && point.y >= FIT_BOTTOM;
      });
    };

    // Fit only ever shrinks as the camera backs off, so bisect for the edge.
    let near = 1.5;
    let far = 12;
    for (let i = 0; i < 14; i++) {
      const mid = (near + far) / 2;
      if (fits(mid)) far = mid;
      else near = mid;
    }
    // The headroom stops at the starting distance, so it never pushes the
    // resting view back; the frame alone does that, when it must.
    const roomy = Math.min(far * ZOOM_HEADROOM, START_DISTANCE);
    const min = Math.max(far, roomy, MIN_DISTANCE);
    controls.minDistance = min;
    controls.maxDistance = Math.max(MAX_DISTANCE, min);
    lastMin.current = min;

    // Back to the viewer's distance, or as near it as this angle allows.
    const settle = Math.max(wanted.current, min);
    if (Math.abs(distance - settle) > 1e-4) {
      camera.position.sub(controls.target).setLength(settle).add(controls.target);
      if (settle === min) lastMin.current = settle;
    }
  });

  return null;
}

/** Mounts only once useGLTF has resolved, since it shares the model's Suspense
 *  boundary. Waits for the second frame: the first one compiles shaders. */
function ReadySignal({ onReady }: { onReady?: () => void }) {
  const frames = useRef(0);
  useFrame(() => {
    if (frames.current > 1) return;
    frames.current += 1;
    if (frames.current === 2) onReady?.();
  });
  return null;
}

/** Contact shadow that hides itself once the camera drops below the device —
 *  otherwise the shadow plane sits between the viewer and the underside. */
function GroundShadow() {
  const ref = useRef<THREE.Group>(null);

  useFrame(({ camera }) => {
    if (ref.current) ref.current.visible = camera.position.y > -HALF_H * 0.5;
  });

  return (
    <group ref={ref}>
      <ContactShadows
        position={[0, -HALF_H - 0.015, 0]}
        opacity={0.25}
        // Wide enough that the blur fades out before the plane's square
        // edges; blur and resolution scale with it to keep the same softness.
        scale={5.5}
        blur={1.9}
        far={1.2}
        resolution={800}
        // Nothing on the device moves, only the camera, so the shadow is
        // drawn once (twice, for safety) rather than every frame: each draw
        // is a depth pass of the whole model plus two blur passes.
        frames={2}
        color="#8a7e6e"
      />
    </group>
  );
}

/** Replaces the model's baked LED strips with procedural, per-stem ones.
 *
 *  The artist baked all four strips into a single emissive texture, so there is
 *  no per-LED geometry to animate — and the bar is continuous (measured: never
 *  dips below 0.80 along an arm), so it cannot be masked into dots either. The
 *  shader instead derives everything from object-space position: which groove a
 *  fragment belongs to, which LED within it, and how far along. Colour comes
 *  from uniforms, so volume can light whole LEDs the way the device does.
 */
/** In effects mode each groove shows its stem's step of the selected effect:
 *  the LEDs from `lo` to `hi`, all one colour by `sign`. */
interface FxDisplay {
  on: { value: number };
  lo: THREE.Vector4;
  hi: THREE.Vector4;
  sign: THREE.Vector4;
}

function patchLedMaterial(
  material: THREE.MeshPhysicalMaterial,
  level: THREE.Vector4,
  amp: THREE.Vector4,
  center: THREE.Vector3,
  power: { value: number },
  fx: FxDisplay,
) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFxOn = fx.on;
    shader.uniforms.uFxLo = { value: fx.lo };
    shader.uniforms.uFxHi = { value: fx.hi };
    shader.uniforms.uFxSign = { value: fx.sign };
    // The device's effect colours: cyan up, magenta down.
    shader.uniforms.uFxPos = { value: new THREE.Color(LED_PALETTE[LED_PALETTE.length - 1]) };
    shader.uniforms.uFxNeg = { value: new THREE.Color("#da66d6") };
    shader.uniforms.uLevel = { value: level };
    shader.uniforms.uAmp = { value: amp };
    shader.uniforms.uCenter = { value: center };
    shader.uniforms.uOn = power;
    shader.uniforms.uDiffuse = material.userData.ledDiffuse ??= { value: 1 };
    shader.uniforms.uBand = { value: new THREE.Vector2(LED_R_MIN, LED_R_MAX) };
    LED_PALETTE.forEach((hex, i) => {
      shader.uniforms[`uLed${i}`] = { value: new THREE.Color(hex) };
    });

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vObjPos;\nuniform vec3 uCenter;",
      )
      // Mesh-local coords are not centred on the device — the GLB does that via
      // the node transform — so subtract the centre here. Without it, +Y does
      // not mean "top half".
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvObjPos = position - uCenter;");

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <map_fragment>",
        `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D( map, vMapUv );
          // The legal text is printed as dark ink in the base map. On the real
          // device it is moulded silicone: the same colour as the shell, read
          // mostly by relief. Pull the glyph colour most of the way to the body tone
          // and let bumpMap (same texture) raise it instead.
          vec3 flatTone = texture2D( map, vec2( 0.02, 0.02 ) ).rgb;
          float lum = max( max( sampledDiffuseColor.r, sampledDiffuseColor.g ), sampledDiffuseColor.b );
          float flatLum = max( max( flatTone.r, flatTone.g ), flatTone.b );
          float ink = 1.0 - smoothstep( 0.45, 0.92, lum / max( flatLum, 1e-4 ) );
          // A trace of the ink is kept so the relief stays legible from a distance.
          sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, flatTone, ink * 0.75 );
          diffuseColor *= sampledDiffuseColor;
        #endif
        // The valley is moulded into the model, so the lights shade it. This
        // is only the ambient light it loses, most at its floor.
        diffuseColor.rgb *= mix( 1.0, VALLEY_SHADE, valley( grooveAt() ) );`,
      )
      .replace(
        "#include <normal_fragment_begin>",
        `#include <normal_fragment_begin>
        // The model's own normal, kept for the top face, where the bumpMap is
        // dropped (see normal_fragment_maps below). The LEDs sit under the
        // silicone with no dish of their own, as on the real device.
        vec3 nShaped = normal;`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        // bumpMap is only wanted for the moulded text underneath; on the top
        // face its texture seams read as hard lines through the valleys.
        normal = mix( normal, nShaped, step( 0.0, vObjPos.y ) );

        // Shape-agnostic crease accent: darkens wherever the surface actually
        // bends, so modelled edges (pad rims, ports, valley sides) read as
        // tactile without any hand-placed geometry to get wrong.
        float curv = clamp( length( fwidth( normal ) ) * 1.8, 0.0, 1.0 );`,
      )
      .replace(
        "#include <aomap_fragment>",
        `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= mix( 1.0, 0.72, curv );`,
      )
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vObjPos;
        // The LEDs' light, kept out of tone mapping; set in the emissive step.
        vec3 ledEmit = vec3( 0.0 );
        uniform vec4 uLevel;
        uniform vec4 uAmp;
        uniform float uFxOn;
        uniform vec4 uFxLo;
        uniform vec4 uFxHi;
        uniform vec4 uFxSign;
        uniform vec3 uFxPos;
        uniform vec3 uFxNeg;
        uniform vec2 uBand;
        uniform float uOn;
        uniform float uDiffuse;
        uniform vec3 uLed0;
        uniform vec3 uLed1;
        uniform vec3 uLed2;
        uniform vec3 uLed3;
        #define LED_COUNT 4.0
        // Spacing along the groove is (0.775-0.325)/4 = 0.113, so this keeps a
        // gap between neighbours and stays on the valley floor.
        #define LED_RADIUS 0.052
        // How far light spreads into the silicone around each LED. Real ones
        // diffuse through the rubber rather than ending at a hard edge.
        #define LED_BLEED 0.058
        // The valley moulded into the model (scripts/model/reshape-grooves.py):
        // a raised cosine across, eased ramps at each end along.
        #define VALLEY_HALF_W 0.1586
        #define VALLEY_IN vec2( 0.2776, 0.4660 )
        #define VALLEY_OUT vec2( 0.6842, 0.8527 )
        #define VALLEY_SHADE 0.95

        // three declares normalMatrix only in the vertex prefix, but WebGL
        // uniforms are per-program, so redeclaring it here picks up the value.
        uniform mat3 normalMatrix;

        struct Groove {
          float armF;
          float along;   // distance along the groove axis
          float dv;      // signed offset across the groove
          vec2 u;        // groove axis in XZ
          vec2 v;        // across-groove direction in XZ
        };

        // Single source of truth for groove and LED placement. Shading and
        // emission both read from here so the valley and the light sitting in
        // it cannot drift apart.
        //
        // Histogramming lit vertices puts the four grooves on the axes
        // (0/90/180/270), so the angle snaps to them — binning between them
        // would split each groove down the middle across two stems. Distance is
        // measured along the groove's OWN axis, not radius from the device
        // centre, which would make every LED boundary an arc.
        Groove grooveAt() {
          Groove g;
          float ang = atan( vObjPos.x, vObjPos.z ) / ( 2.0 * PI ) + 0.5;
          g.armF = mod( floor( ang * 4.0 + 0.5 ), 4.0 );
          float theta = ( g.armF / 4.0 - 0.5 ) * 2.0 * PI;
          g.u = vec2( sin( theta ), cos( theta ) );
          g.v = vec2( g.u.y, -g.u.x );

          g.along = dot( vObjPos.xz, g.u );
          g.dv = dot( vObjPos.xz, g.v );
          return g;
        }

        float easeRamp( float t ) {
          return 0.5 - 0.5 * cos( PI * clamp( t, 0.0, 1.0 ) );
        }

        // How deep the valley is here, as a share of its deepest: 1 on the
        // floor, 0 on the dome. The same shape as the mesh.
        float valley( Groove g ) {
          float across = 0.5 + 0.5 * cos( PI * min( abs( g.dv ) / VALLEY_HALF_W, 1.0 ) );
          float along = easeRamp( ( g.along - VALLEY_IN.x ) / ( VALLEY_IN.y - VALLEY_IN.x ) )
                      * ( 1.0 - easeRamp( ( g.along - VALLEY_OUT.x ) / ( VALLEY_OUT.y - VALLEY_OUT.x ) ) );
          return across * along * step( 0.0, vObjPos.y );
        }


        // mix() chain rather than an indexed array: the index is computed, and
        // GLSL ES 1.0 only allows constant expressions for uniform array reads.
        vec3 ledPalette( float i ) {
          vec3 c = uLed0;
          c = mix( c, uLed1, step( 0.5, i ) );
          c = mix( c, uLed2, step( 1.5, i ) );
          c = mix( c, uLed3, step( 2.5, i ) );
          return c;
        }

        // Light from every LED in the groove, summed, so neighbouring glows blend
        // with no seam at cell boundaries. Each LED is a near-white hot core, a
        // saturated halo, and a wide faint bleed into the surrounding silicone,
        // the way a real LED reads through a rubber skin. The palette is
        // pastel, so it is pushed toward saturation first; ACES tone mapping
        // would otherwise wash every LED out to the same off-white.
        //
        // Volume lights WHOLE LEDs: LED i is on once nLit passes it, so
        // dragging never leaves one half-lit.
        // In effects mode the lit range is lo..hi in one colour instead.
        vec3 ledGlow( Groove g, float nLit, float fxLo, float fxHi, vec3 fxTint ) {
          vec3 glow = vec3( 0.0 );
          for ( int k = 0; k < 4; k++ ) {
            float i = float( k );
            float c = mix( uBand.x, uBand.y, ( i + 0.5 ) / LED_COUNT );
            float d = length( vec2( g.along - c, g.dv ) );
            vec3 lc = mix( ledPalette( i ), fxTint, uFxOn );
            float lit = mix(
              step( i + 0.5, nLit ),
              step( fxLo - 0.5, i ) * step( i, fxHi + 0.5 ),
              uFxOn
            );
            lc = max( mix( vec3( dot( lc, vec3( 0.299, 0.587, 0.114 ) ) ), lc, 1.6 ), 0.0 );
            float core = 1.0 - smoothstep( LED_RADIUS * 0.15, LED_RADIUS * 0.8, d );
            float halo = exp( -( d * d ) / ( LED_RADIUS * LED_RADIUS * 1.1 ) );
            float bleed = exp( -( d * d ) / ( LED_BLEED * LED_BLEED * 2.5 * uDiffuse * uDiffuse ) );
            glow += ( mix( lc, vec3( 1.0 ), 0.12 ) * core * 0.8 + lc * halo * 0.75 + lc * bleed * 0.22 * uDiffuse )
                  * lit;
          }
          return glow;
        }`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        // Runs unconditionally: the LEDs come from the emissive colour and the
        // groove maths, never from a texture.
        `
        {
          Groove g = grooveAt();

          // One-hot select instead of dynamic array indexing, which GLSL ES 1.0
          // does not allow on uniforms.
          vec4 onehot = vec4(
            step( -0.5, g.armF ) * step( g.armF, 0.5 ),
            step( 0.5, g.armF ) * step( g.armF, 1.5 ),
            step( 1.5, g.armF ) * step( g.armF, 2.5 ),
            step( 2.5, g.armF ) * step( g.armF, 3.5 )
          );
          float lvl = dot( uLevel, onehot );
          float a = dot( uAmp, onehot );

          // How many whole LEDs this groove's level lights.
          float nLit = ceil( lvl * LED_COUNT - 0.0001 );

          // Top face only — the pattern is derived from XZ, so without this it
          // mirrors onto the underside.
          float topOnly = step( 0.0, vObjPos.y );

          // Held back and added after tone mapping (below): ACES turns bright
          // saturated light pastel, so the real LEDs' red and blue came out
          // salmon and baby blue.
          float fxSign = dot( uFxSign, onehot );
          vec3 fxTint = fxSign < -0.5 ? uFxNeg : uFxPos;
          ledEmit = totalEmissiveRadiance *
            ledGlow( g, nLit, dot( uFxLo, onehot ), dot( uFxHi, onehot ), fxTint )
            * topOnly * uOn * ( 0.8 + a * 1.2 );
          totalEmissiveRadiance = vec3( 0.0 );
        }
        `,
      )
      .replace(
        "#include <tonemapping_fragment>",
        "#include <tonemapping_fragment>\n        gl_FragColor.rgb += ledEmit;",
      );
  };
  material.needsUpdate = true;
}

function Device({
  volumes,
  amplitudes,
  onStemVolume,
  onTogglePlay,
  onVolumeStep,
  onTogglePower,
  onHoldStem,
}: Props) {
  const { scene } = useGLTF(MODEL_URL);
  const reduceMotion = useReducedMotion();
  const deviceColor = usePlayerStore((s) => s.deviceColor);
  const isOn = usePlayerStore((s) => s.isOn);
  const maxAnisotropy = useThree((s) => s.gl.capabilities.getMaxAnisotropy());
  const controls = useThree((s) => s.controls) as { enabled: boolean } | null;
  // OrbitControls attaches to r3f's event source (the div around the canvas,
  // not the canvas) and sets touch-action: none on it.
  const eventSource = useThree((s) => (s.events.connected ?? s.gl.domElement) as HTMLElement);
  const drag = useRef<DragState>(idle());
  // Whether the touch going on started on the model.
  const onModel = useRef(false);

  // Vertical swipes beside the device scroll the page (.device-touch in
  // app.css overrides OrbitControls' touch-action: none). A touch that lands
  // on the model cancels that scroll, so the device turns any way under a
  // finger and grooves drag in any direction. Pointer events come before
  // touch events, so handleDown has already seen the touch by the time
  // touchstart arrives.
  useEffect(() => {
    const claim = (e: TouchEvent) => {
      if (onModel.current || drag.current.mode !== "none") e.preventDefault();
    };
    eventSource.addEventListener("touchstart", claim, { passive: false });
    return () => eventSource.removeEventListener("touchstart", claim);
  }, [eventSource]);

  // Power and isolate fire on a timer while still held, so the device reacts
  // under your finger instead of waiting for release.
  const holdTimer = useRef<number | null>(null);
  const clearHold = () => {
    if (holdTimer.current !== null) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  };

  const releaseIsolate = () => {
    if (drag.current.isolating && drag.current.stem) onHoldStem?.(drag.current.stem, false);
  };
  const releaseRef = useRef(releaseIsolate);
  releaseRef.current = releaseIsolate;

  // Safety net: if the pointer is released off the model, the mesh never sees
  // pointerup and OrbitControls would stay disabled forever.
  useEffect(() => {
    const end = () => {
      clearHold();
      releaseRef.current();
      drag.current = idle();
      onModel.current = false;
      if (controls) controls.enabled = true;
      document.body.style.cursor = "";
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      clearHold();
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [controls]);

  const handleDown = (e: ThreeEvent<PointerEvent>) => {
    if (e.pointerType === "touch") onModel.current = true;
    const zone = zoneAt(e.point);
    if (!zone) return; // not a control — let OrbitControls orbit
    // While powered off only the top button responds, so it can switch back on.
    if (!isOn && zone.kind !== "button") return;
    e.stopPropagation();
    if (controls) controls.enabled = false;
    drag.current = {
      mode: zone.kind,
      stem: zone.kind === "groove" ? zone.stem : null,
      delta: zone.kind === "volume" ? zone.delta : 0,
      sx: e.clientX,
      sy: e.clientY,
      t0: performance.now(),
      firedHold: false,
      isolating: false,
    };
    if (zone.kind === "groove") {
      onStemVolume?.(zone.stem, zone.value);
      // In effects mode the whole groove sets the effect; holding isolates nothing.
      if (zone.value >= ISOLATE_FROM && !usePlayerStore.getState().effectsMode) {
        const stem = zone.stem;
        clearHold();
        holdTimer.current = window.setTimeout(() => {
          holdTimer.current = null;
          drag.current.isolating = true;
          onHoldStem?.(stem, true);
        }, ISOLATE_HOLD_MS);
      }
    }
    if (zone.kind === "button") {
      clearHold();
      holdTimer.current = window.setTimeout(() => {
        holdTimer.current = null;
        drag.current.firedHold = true;
        onTogglePower?.();
      }, POWER_HOLD_MS);
    }
  };

  const handleMove = (e: ThreeEvent<PointerEvent>) => {
    if (drag.current.mode === "none") {
      document.body.style.cursor = zoneAt(e.point) ? "pointer" : "";
      return;
    }
    if (drag.current.mode === "button") {
      const moved = Math.hypot(e.clientX - drag.current.sx, e.clientY - drag.current.sy);
      if (moved >= 6) clearHold();
      return;
    }
    if (drag.current.mode !== "groove") return;
    e.stopPropagation();
    // Dragging along the groove sets its level; only a still hold isolates.
    if (Math.hypot(e.clientX - drag.current.sx, e.clientY - drag.current.sy) >= 6) clearHold();
    const zone = zoneAt(e.point);
    // Only track the groove that was grabbed, so a wandering finger cannot
    // jump the value onto a neighbouring stem.
    if (zone?.kind === "groove" && zone.stem === drag.current.stem) {
      onStemVolume?.(zone.stem, zone.value);
    }
  };

  const handleUp = (e: ThreeEvent<PointerEvent>) => {
    if (drag.current.mode === "none") return;
    e.stopPropagation();
    clearHold();
    releaseIsolate();
    const moved = Math.hypot(e.clientX - drag.current.sx, e.clientY - drag.current.sy);
    // Treat as a press only if it was a tap, not the start of an orbit.
    if (moved < 6) {
      // Power already fired mid-hold; releasing must not also toggle play.
      if (drag.current.mode === "button" && !drag.current.firedHold && isOn) {
        onTogglePlay?.();
      }
      if (drag.current.mode === "volume") onVolumeStep?.(drag.current.delta);
    }
    drag.current = idle();
    if (controls) controls.enabled = true;
  };

  const level = useRef(new THREE.Vector4(1, 1, 1, 1));
  const amp = useRef(new THREE.Vector4(0, 0, 0, 0));
  const power = useRef({ value: 1 });
  const fx = useRef<FxDisplay>({
    on: { value: 0 },
    lo: new THREE.Vector4(),
    hi: new THREE.Vector4(-1, -1, -1, -1),
    sign: new THREE.Vector4(),
  });
  // The shell material can be rebuilt without deviceColor changing (a
  // remount, or a hot reload in dev). Applying the colourway only on colour
  // changes left a rebuilt shell in its default tan while the picker showed
  // another colour, so it is also applied as the material is built, and the
  // effect below re-runs on every rebuild.
  const build = useMemo(() => {
    let shell = null as { mesh: THREE.Mesh; center: THREE.Vector3 } | null;
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;

      let mat = mesh.material as THREE.MeshPhysicalMaterial;
      // Only the outer shell is a closed solid. The port cavities and speaker
      // are open surfaces whose inner walls are back-faces, so forcing
      // FrontSide on them punched holes in the cutouts.
      mat.side = mat.name === "Stemplayer" ? THREE.FrontSide : THREE.DoubleSide;
      if (mat.name === "Stemplayer") {
        // The loader gives us MeshStandardMaterial, which has no transmission.
        // Rebuild as physical, carrying the base map across. The LEDs are
        // drawn by the shader (patchLedMaterial); the artist's baked LED map
        // was never sampled, so it has been stripped from the GLB.
        const phys = new THREE.MeshPhysicalMaterial({
          name: mat.name,
          map: mat.map,
          emissive: mat.emissive,
          metalness: mat.metalness,
          roughness: mat.roughness,
          side: mat.side,
        });
        phys.ior = 1.46;
        phys.clearcoatRoughness = 0.6;
        // Silicone has a soft, slightly velvety rim where it turns away from
        // the viewer; sheen gives that instead of reading as matte plastic.
        phys.sheen = 0.35;
        phys.sheenRoughness = 0.6;
        phys.sheenColor.set("#fff1e6"); // cooled for Clear in applyColorway
        mesh.material = phys;
        mat = phys;
        applyColorway(phys, usePlayerStore.getState().deviceColor);
        mat.emissiveIntensity = 1.15;
        // Reuse the base map as a height field so the legal text stands proud.
        // Negative scale because the glyphs are the map's *dark* pixels.
        if (mat.map) {
          mat.map.anisotropy = maxAnisotropy;
          mat.bumpMap = mat.map;
          mat.bumpScale = -0.1;
        }
        mesh.geometry.computeBoundingBox();
        const center = new THREE.Vector3();
        mesh.geometry.boundingBox!.getCenter(center);
        patchLedMaterial(mat, level.current, amp.current, center, power.current, fx.current);
        shell = { mesh, center };
      }
    });
    // Added after the traversal, so it doesn't walk the parts it adds. A
    // rebuild replaces the last build's interior rather than stacking another.
    if (shell) {
      const old = shell.mesh.getObjectByName(INTERIOR_NAME);
      if (old) shell.mesh.remove(old);
      const interior = buildClearInterior();
      interior.position.copy(shell.center);
      interior.visible = usePlayerStore.getState().deviceColor === "clear";
      shell.mesh.add(interior);
    }
    return {};
  }, [scene, maxAnisotropy]);

  // Tints whatever material is on the shell now. Holding a reference to the
  // one useMemo built isn't safe: Strict Mode can build twice and keep the
  // first result, leaving the effect tinting a material nothing renders.
  useEffect(() => {
    scene.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.MeshPhysicalMaterial | undefined;
      if ((obj as THREE.Mesh).isMesh && mat?.name === "Stemplayer") applyColorway(mat, deviceColor);
      // Only Clear is see-through; the opaque shells would hide it anyway,
      // but it would still cost draw calls.
      if (obj.name === INTERIOR_NAME) obj.visible = deviceColor === "clear";
    });
  }, [scene, build, deviceColor]);

  useFrame(({ clock }) => {
    const l = level.current;
    const a = amp.current;
    const { status, processingProgress } = usePlayerStore.getState();

    // While the song separates, the device itself is the progress indicator:
    // each groove fills hub to rim in turn. With reduced motion they hold
    // still at the job's progress instead.
    if (status === "processing") {
      power.current.value = 1;
      const t = clock.getElapsedTime();
      for (let i = 0; i < 4; i++) {
        const v = reduceMotion
          ? Math.max(0.2, processingProgress / 100)
          : (t * 0.9 + i * 0.25) % 1.2; // clamped below, so each arm holds full briefly
        l.setComponent(i, Math.min(1, v));
        a.setComponent(i, 0);
      }
      return;
    }

    power.current.value = isOn ? 1 : 0;
    const { effectsMode, fx: steps, fxTarget } = usePlayerStore.getState();
    const display = fx.current;
    display.on.value = effectsMode ? 1 : 0;
    for (let i = 0; i < 4; i++) {
      const stem = ARM_ORDER[i];
      l.setComponent(i, volumes[stem] ?? 0);
      a.setComponent(i, amplitudes[stem] ?? 0);
      const leds = effectsMode ? fxLeds(fxTarget, steps[stem][fxTarget], LED_PALETTE.length) : null;
      display.lo.setComponent(i, leds?.lo ?? 0);
      display.hi.setComponent(i, leds?.hi ?? -1);
      display.sign.setComponent(i, leds?.sign ?? 0);
    }
  });

  return (
    <primitive
      object={scene}
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={handleUp}
      onPointerOut={() => {
        if (drag.current.mode === "none") document.body.style.cursor = "";
      }}
    />
  );
}
