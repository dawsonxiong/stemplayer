"""The player trims LAME's encoder delay so that player time matches the time
of the separated tensors, which the beat grid is measured in. This pins that
delay for the encoder production uses: lameenc at 192 kbps, quality 5."""

from __future__ import annotations

import io

import lameenc
import numpy as np
import soundfile as sf

RATE = 44100
ENCODER_DELAY = 1105  # 576 + 529: LAME's own delay plus mpg123's decoder delay


def encode(stereo: np.ndarray) -> bytes:
    enc = lameenc.Encoder()
    enc.set_bit_rate(192)
    enc.set_in_sample_rate(RATE)
    enc.set_channels(2)
    enc.set_quality(5)
    pcm = (np.clip(stereo, -1, 1) * 32767).astype(np.int16)
    return bytes(enc.encode(pcm.tobytes()) + enc.flush())


def test_impulse_arrives_after_the_encoder_delay():
    at = 20000
    stereo = np.zeros((RATE * 2, 2))
    stereo[at] = 0.9
    decoded, rate = sf.read(io.BytesIO(encode(stereo)), dtype="float32")
    assert rate == RATE
    peak = int(np.argmax(np.abs(decoded[:, 0])))
    assert abs(peak - (at + ENCODER_DELAY)) <= 2


def test_no_tag_frame():
    # A Xing/Info frame would decode as 1152 samples of silence and shift
    # every frame index in app/lib/audio/mp3-frames.ts.
    data = encode(np.zeros((RATE, 2)))
    first = data[:626]
    assert first[:2] == b"\xff\xfb"
    assert b"Xing" not in first and b"Info" not in first
