import io
import sys
from types import SimpleNamespace

import numpy as np
import pytest

from pipeline import transcribe_audio


def install_fake_av(monkeypatch, frame_lengths):
    seen = []

    class Frame:
        sample_rate = transcribe_audio.SAMPLE_RATE

        def __init__(self, samples):
            self.samples = samples

        def to_ndarray(self):
            seen.append(("collected", self.samples))
            return np.full((1, self.samples), 16384, dtype=np.int16)

    class Container:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            seen.append("closed")

        def decode(self, *, audio):
            assert audio == 0
            for samples in frame_lengths:
                seen.append(("decoded", samples))
                yield Frame(samples)

    monkeypatch.setitem(sys.modules, "av", SimpleNamespace(
        open=lambda _, mode: Container(),
        AudioResampler=lambda **_: SimpleNamespace(resample=lambda frame: [] if frame is None else [frame]),
    ))
    return seen


def test_decode_stops_pulling_frames_when_budget_is_exceeded(monkeypatch):
    seen = install_fake_av(monkeypatch, [8000, 8000, 4000, 100])
    with pytest.raises(transcribe_audio.AudioTooLong):
        transcribe_audio.decode_with_budget(io.BytesIO(), 1)
    assert seen == [
        ("decoded", 8000), ("collected", 8000),
        ("decoded", 8000), ("collected", 8000),
        ("decoded", 4000), "closed",
    ]


def test_decode_keeps_exact_limit_and_normalizes_samples(monkeypatch):
    seen = install_fake_av(monkeypatch, [8000, 8000])
    decoded = transcribe_audio.decode_with_budget(io.BytesIO(), 1)
    assert decoded.dtype == np.float32
    assert decoded.shape == (16000,)
    assert np.all(decoded == 0.5)
    assert seen[-1] == "closed"


def test_worker_rejects_directories_used_as_model_artifacts(tmp_path):
    (tmp_path / "model.bin").mkdir()
    (tmp_path / "config.json").write_text("{}", encoding="utf-8")
    (tmp_path / "tokenizer.json").write_text("{}", encoding="utf-8")
    valid, reason = transcribe_audio.validate_model_dir(tmp_path)
    assert not valid
    assert "model.bin" in reason
