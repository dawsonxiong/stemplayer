# Third-party notices

Code adapted from other projects, with their licences.

## stemkit

`modal/analysis.py`'s key detection (`chroma` and `detect_key`, which now use Albrecht–Shanahan profiles in place of stemkit's Krumhansl–Kessler ones) and the key test signals in `modal/tests/test_analysis.py` are adapted from stemkit's `python/key.py` and `python/tests/test_key.py` (https://github.com/danielravina/stemkit).

```
MIT License

Copyright (c) 2026 Daniel Ravina

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## beat_this

Beat and downbeat tracking on Modal uses beat_this (https://github.com/CPJKU/beat_this) and its `final0` checkpoint, both MIT-licensed (Copyright (c) 2024 Institute of Computational Perception, JKU Linz, Austria). They're installed into the Modal image, not copied here.

## Signalsmith Stretch

Pitch shifting uses Signalsmith Stretch (https://signalsmith-audio.co.uk/code/stretch/), installed as the `signalsmith-stretch` package, MIT-licensed (Copyright (c) Geraint Luff / Signalsmith Audio Ltd.). It's served as the package ships it, not copied here.

## Mel-Band RoFormer

Vocal separation on Modal uses Kimberley Jensen's Mel-Band RoFormer vocal checkpoint (https://huggingface.co/KimberleyJSN/melbandroformer, MIT-licensed), downloaded into the Modal image at a pinned revision and checked by sha256, not copied here. The network that runs it, `modal/stemsep/roformer.py` (vendored from stemsep), is adapted from ZFTurbo's Music-Source-Separation-Training (`models/bs_roformer/mel_band_roformer.py`, https://github.com/ZFTurbo/Music-Source-Separation-Training), which builds on lucidrains' BS-RoFormer (https://github.com/lucidrains/BS-RoFormer).

```
MIT License

Copyright (c) 2024 Roman Solovyev (ZFTurbo)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

```
MIT License

Copyright (c) 2023 Phil Wang

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
