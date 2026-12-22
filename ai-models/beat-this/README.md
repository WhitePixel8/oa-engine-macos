# Beat This! (beat and downbeat tracking) — used by Auto Cue

`beat_this.onnx` is the `final0` checkpoint of Beat This! (Foscarin, Schlüter, Widmer, ISMIR 2024), in the ONNX export published at
https://huggingface.co/musetric/beat-this-onnx (SHA-256 `1337dc6c21257ed6b803418efc320df42b5d8eb296ef16648ef60457cd4b9e55`).
`config.json` is that export's description of the input it expects. The program computes the log-mel input itself (`analysis/auto_cue.py`).

Original project: https://github.com/CPJKU/beat_this

## License (MIT)

Copyright (c) 2024 Institute of Computational Perception, JKU Linz, Austria

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"),
to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
IN THE SOFTWARE.
