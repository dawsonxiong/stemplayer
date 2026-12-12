# STEM's device models

`stem1.glb` (Stem Player) and `stem2.glb` (Stem 2) are the 3D models Stem Desktop 1.2 draws its device views from, converted from its own `models/*.mesh` format by `scripts/model/sm3d-to-glb.py`. STEM's developer gave permission to unpack the app and use them.

They are reference, not app assets: nothing imports them. The app's own model is `app/assets/stemplayer.glb`, which has texture coordinates, PBR materials and the parts the Clear colourway shows through, none of which these have.

## What's in them

| | Stem Player | Stem 2 |
|---|---|---|
| Vertices / triangles | 24,618 / 46,000 | 43,047 / 67,398 |
| Size (x × y × z, y up) | 2.00 × 0.92 × 1.97 | 2.00 × 0.81 × 2.00 |
| Parts (one material each) | body, port | body, grille, button, glyph, port |
| Named points | 29 | 23 |

Each part is a primitive coloured the way Stem Desktop colours it. Each named point is an empty child node named after it, with its outward normal and radius in the node's `extras`:

- **Stem Player:** `centre` (the button), `n1`–`n4`, `e1`–`e4`, `s1`–`s4`, `w1`–`w4` (the four LEDs in each groove, hub to rim), `n-arm` … `w-arm` (each whole groove), `next`, `prev`, `vol-up`, `vol-down`, `power`, `jack`, `usb`, `grille`.
- **Stem 2:** `n`, `e`, `s`, `w` and their `-pad`s, `top`, `grille-n` … `grille-w`, `aux`, `usb`, `pinhole`, `vol-down`, `vol-up`, `bluetooth`, `power`, `prev`, `next`, `fm`.

The Stem Player's grooves run along the diagonals here (`n1` is toward +x, −z), and `centre` is a hair off the origin. The app's model has its grooves on the axes: move `centre` to the origin and rotate 45° about y to compare the two. Its surface is slightly lumpy in places, like a cleaned-up scan, so take measurements from it rather than render it as is.

## What the app took from them

- **Grooves:** the Stem Player's grooves are soft valleys, a raised cosine 0.036 deep and ±0.16 wide that ramps in from 0.28 to 0.47 from the centre and out from 0.69 to 0.86. `scripts/model/reshape-grooves.py` moulds that shape into the app's model.
- **LEDs:** four in each groove, centred 0.384, 0.498, 0.611 and 0.725 from the centre (0.381 to 0.719 at the app model's scale).
- **Side layout:** the app's model had the same side parts in a different order. `scripts/model/side-layout.py` mirrors two stretches of its rim to STEM's order: going round from the next/prev pad (two dots), then the volume pad (− then +), the power pad, the speaker grille, and the port pad (headphone jack, then USB-C).
- **Side detail:** `scripts/model/stem-side.py` then replaces those two stretches of rim with STEM's own surface: raised pads with rounded rims and sculpted + and − glyphs. STEM's relief (how far each point sits in from its wall) is laid onto this model's wall, so the seams meet exactly. STEM's holes are hand-shaped (out of round by up to 8%), so `scripts/model/holes.py` rebuilds the grille's pad and the port pad where they sit, out to plain wall: exact circles and a slot with rounded lips, in pads set into this model's wall. The grille's pad is measured off STEM's (a sunk stadium floor, a ridge and a groove), so neither its scan roughness nor a seam shows. The grille's holes are dark tubes (a `Port` primitive); the jack steps in at a metal ring, and the USB-C socket has a metal sleeve and a tongue with gold contacts. STEM's port pad is an insert with a ragged gap round it; here it is one clean pocket. Every new point takes one plain spot of the colour map, which the app also uses as a bump map, so no triangle spans the underside's printed text. The speaker cloth and the old USB-C connector are dropped: they sat behind the old shallow holes and would cut through the new ones. Rebuild with `python3 -I scripts/model/stem-side.py <side-layout output> docs/research/models/stem1.glb app/assets/stemplayer.glb`. `scripts/model/meshcut.py` holds the cutting and stitching both scripts share.
