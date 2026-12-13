"""
Optional GPU Audio-to-MIDI Accelerator Installer for QuYin 3D Instrument Workshop.

Out of the box, QuYin already works in:
  - Pure Browser Mode (GitHub Pages / offline PWA): TensorFlow.js + Spotify Basic Pitch
  - Local Server Fast Mode (`serve_workshop.py`): native ONNX Runtime + Librosa HPSS

Run this optional script ONLY if you want to unlock CUDA GPU high-precision engines on NVIDIA GPUs:
  - ByteDance Piano Transcription (`piano_transcription_inference`: velocity + real CC64 sustain pedal)
  - Meta HTDemucs (`demucs`: 4-stem vocal/drums/bass/other separation)

Usage:
  python scripts/install_gpu_transcriber.py --check
  python scripts/install_gpu_transcriber.py --install-piano
"""
import argparse
import importlib.util
import subprocess
import sys


def check():
    for pkg in ("torch", "onnxruntime", "librosa", "soundfile", "piano_transcription_inference", "demucs"):
        ok = importlib.util.find_spec(pkg) is not None
        print(f"  {pkg:30s}: {'INSTALLED' if ok else 'not installed'}")


def main():
    parser = argparse.ArgumentParser(description="Optional GPU Transcriber Setup for QuYin Workshop")
    parser.add_argument("--check", action="store_true", help="Check installed optional ML packages")
    parser.add_argument("--install-piano", action="store_true", help="Install ByteDance piano_transcription_inference")
    parser.add_argument("--install-demucs", action="store_true", help="Install Meta Demucs 4-stem separator")
    args = parser.parse_args()

    if args.check or (not args.install_piano and not args.install_demucs):
        print("QuYin Local Transcriber Dependency Status:")
        check()
        print("\nTip: Basic Pitch ONNX + Librosa HPSS already works without PyTorch.")
        print("To unlock CUDA GPU engines, install PyTorch CUDA first (https://pytorch.org/get-started/locally/),")
        print("then run: python scripts/install_gpu_transcriber.py --install-piano")
        return

    pkgs = []
    if args.install_piano:
        pkgs.extend(["piano-transcription-inference", "mido"])
    if args.install_demucs:
        pkgs.append("demucs")
    if pkgs:
        cmd = [sys.executable, "-m", "pip", "install", *pkgs]
        print("Running:", " ".join(cmd))
        subprocess.check_call(cmd)


if __name__ == "__main__":
    main()
