#!/usr/bin/env python3
"""Writes tv/app/src/mobile/assets/speech.bin: Silero VAD v6's numbers as SyncSpeech.kt reads them.

    python3 tools/speech-weights.py silero_vad_v6.onnx     (needs onnx and numpy)

The model (MIT) comes with faster-whisper: faster_whisper/assets/silero_vad_v6.onnx.
"""
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper

parts = {i.name: numpy_helper.to_array(i) for i in onnx.load(sys.argv[1]).graph.initializer}
out = []
for n in range(4):
    # (output, input, kernel) to (input, kernel, output)
    out += [parts[f"encoder.conv_layers.{n}.weight"].transpose(1, 2, 0), parts[f"encoder.conv_layers.{n}.bias"]]
gates, kept, bias = (parts[k][0] for k in ("onnx::LSTM_209", "onnx::LSTM_210", "onnx::LSTM_211"))
out += [gates.T, kept.T, bias[:512] + bias[512:], parts["decoder.conv1d.weight"].ravel(), parts["decoder.conv1d.bias"]]
data = np.concatenate([p.ravel() for p in out]).astype("<f2")
target = Path(__file__).parent.parent / "tv/app/src/mobile/assets/speech.bin"
target.parent.mkdir(exist_ok=True)
target.write_bytes(data.tobytes())
print(target, data.size, "numbers", target.stat().st_size, "bytes")
