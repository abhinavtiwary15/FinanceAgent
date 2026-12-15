"""Local CPU speech-to-text runner using faster-whisper with stdin memory input."""

import argparse
import io
import json
import os
from pathlib import Path
import sys

# Force offline mode for any underlying hub/model loader before importing faster_whisper.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

REQUIRED_MODEL_FILES = ("model.bin", "config.json")
VOCAB_FILES = ("tokenizer.json", "vocabulary.json", "vocabulary.txt")
SAMPLE_RATE = 16000


class AudioTooLong(ValueError):
    pass


def decode_with_budget(audio, max_duration):
    import av
    import numpy as np

    limit = int(max_duration * SAMPLE_RATE)
    samples = 0
    chunks = []
    resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)

    def append_frames(frames):
        nonlocal samples
        for frame in frames:
            samples += frame.samples
            if samples > limit:
                raise AudioTooLong
            chunks.append(frame.to_ndarray().reshape(-1))

    with av.open(audio, mode="r") as container:
        for frame in container.decode(audio=0):
            # Avoid resampling a single decoded frame that already exceeds the entire budget.
            if frame.samples * SAMPLE_RATE > limit * frame.sample_rate:
                raise AudioTooLong
            append_frames(resampler.resample(frame))
        append_frames(resampler.resample(None))

    if not chunks:
        return np.empty(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def _emit(payload, code=0):
    sys.stdout.write(json.dumps(payload, ensure_ascii=True) + "\n")
    sys.stdout.flush()
    return code


def is_readable_file(path):
    try:
        if not path.is_file():
            return False
        with path.open("rb"):
            return True
    except OSError:
        return False


def validate_model_dir(model_dir):
    if not model_dir.is_dir():
        return False, "Local speech model directory is missing or not a directory."
    for name in REQUIRED_MODEL_FILES:
        if not is_readable_file(model_dir / name):
            return False, f"Local speech model directory needs a readable required file: {name}."
    if not any(is_readable_file(model_dir / name) for name in VOCAB_FILES):
        return False, "Local speech model directory needs a readable tokenizer/vocabulary file."
    return True, None


def main():
    # The Node service reads JSON from stdout as UTF-8 regardless of the host code page.
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Transcribe a local audio stream or file on CPU with faster-whisper.")
    parser.add_argument("--stdin", action="store_true", help="Read raw audio bytes from standard input (memory-only).")
    parser.add_argument("--model-dir", required=True, help="Operator-managed local Whisper model directory.")
    parser.add_argument("--language", default="auto", choices=["auto", "en", "hi"], help="Language hint or auto-detect.")
    parser.add_argument("--max-duration", type=float, default=60.0, help="Maximum audio duration in seconds.")
    parser.add_argument("--max-bytes", type=int, default=4 * 1024 * 1024, help="Maximum input audio byte length.")
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    ok_dir, dir_error = validate_model_dir(model_dir)
    if not ok_dir:
        return _emit({"ok": False, "unavailable": True, "error": dir_error})

    raw = sys.stdin.buffer.read(args.max_bytes + 1)
    if not raw:
        return _emit({"ok": False, "status": 400, "error": "Audio stream is empty."})
    if len(raw) > args.max_bytes:
        return _emit({"ok": False, "status": 413, "error": "Audio stream exceeds maximum byte limit."})

    try:
        from faster_whisper import WhisperModel
    except ModuleNotFoundError:
        return _emit({
            "ok": False,
            "unavailable": True,
            "error": "faster-whisper is not installed on this host.",
        })

    try:
        decoded = decode_with_budget(io.BytesIO(raw), args.max_duration)
        decoded_seconds = len(decoded) / SAMPLE_RATE
        if decoded_seconds <= 0.0:
            return _emit({"ok": False, "status": 400, "error": "Audio contains no decodable samples."})
        model = WhisperModel(
            str(model_dir),
            device="cpu",
            compute_type="int8",
            local_files_only=True,
        )
        lang_arg = None if args.language == "auto" else args.language
        segments, info = model.transcribe(
            decoded,
            language=lang_arg,
            beam_size=1,
            vad_filter=True,
        )
        duration = float(getattr(info, "duration", decoded_seconds) or decoded_seconds)
        if duration > args.max_duration:
            return _emit({
                "ok": False,
                "status": 422,
                "error": f"Audio clip exceeds the {int(args.max_duration)} second maximum.",
            })
        parts = []
        for segment in segments:
            chunk = (getattr(segment, "text", "") or "").strip()
            if chunk:
                parts.append(chunk)
        text = " ".join(parts).strip()
        detected = getattr(info, "language", None) or args.language
        return _emit({
            "ok": True,
            "text": text,
            "language": detected,
            "duration_seconds": round(duration, 2),
            "provenance": "local-speech-to-text",
            "draft_only": True,
        })
    except AudioTooLong:
        return _emit({
            "ok": False,
            "status": 422,
            "error": f"Audio clip exceeds the {int(args.max_duration)} second maximum.",
        })
    except Exception as exc:  # noqa: BLE001
        return _emit({
            "ok": False,
            "status": 422,
            "error": f"Could not decode or transcribe audio ({type(exc).__name__}).",
        })


if __name__ == "__main__":
    raise SystemExit(main())
