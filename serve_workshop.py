"""Resilient multi-threaded static & optional local AI transcription server for QuYin 3D Instrument Workshop."""
import functools
import gzip
import http.server
import io
import json
import math
import mimetypes
import os
import socket
import stat
import sys
import threading
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))
MAX_AUDIO_UPLOAD_BYTES = 35 * 1024 * 1024  # 35 MB safety cap
_TRANSCRIBE_SEM = threading.Semaphore(2)
_JOBS = {}
_JOB_LOCK = threading.Lock()


def _job_key(parsed):
    value = urllib.parse.parse_qs(parsed.query).get("job", [""])[0]
    return value if len(value) == 32 and all(c in '0123456789abcdef' for c in value) else None


_TEXT_EXTENSIONS = (".html", ".js", ".mjs", ".css", ".webmanifest", ".json", ".svg")

if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

try:
    from scripts import local_transcriber as _local_transcriber
except Exception:
    _local_transcriber = None

mimetypes.add_type("model/gltf-binary", ".glb")
mimetypes.add_type("text/javascript; charset=utf-8", ".js")
mimetypes.add_type("text/javascript; charset=utf-8", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/octet-stream", ".bin")
mimetypes.add_type("application/octet-stream", ".onnx")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("audio/midi", ".mid")
mimetypes.add_type("audio/midi", ".midi")
mimetypes.add_type("audio/mpeg", ".mp3")


@functools.lru_cache(maxsize=64)
def _gzip_asset(path, mtime_ns, size):
    # Include the file revision in the key so live edits invalidate the result.
    with open(path, "rb") as source:
        return gzip.compress(source.read(), compresslevel=5, mtime=0)


def _accepts_gzip(header):
    for entry in header.lower().split(","):
        encoding, _, params = entry.strip().partition(";")
        if encoding.strip() == "gzip":
            try:
                return not params or float(params.partition("=")[2]) > 0
            except ValueError:
                return False
    return False


class WorkshopHandler(http.server.SimpleHTTPRequestHandler):
    _last_response_code = 200

    def send_response(self, code, message=None):
        self._last_response_code = int(code)
        super().send_response(code, message)

    def _send_json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass

    def _parse_float_param(self, qs, key, default):
        try:
            v = float(qs.get(key, [str(default)])[0])
            return v if math.isfinite(v) else default
        except (ValueError, TypeError):
            return default

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path or "/")
        if parsed.path == "/api/transcribe/progress":
            with _JOB_LOCK:
                state = dict(_JOBS.get(_job_key(parsed), {}))
            self._send_json(200, state)
            return
        if parsed.path == "/api/transcribe/capabilities":
            if _local_transcriber is None:
                self._send_json(200, {"available": False, "engines": []})
                return
            try:
                self._send_json(200, _local_transcriber.get_capabilities())
            except Exception as exc:
                self._send_json(200, {"available": False, "engines": [], "error": str(exc)})
            return
        super().do_GET()

    def send_head(self):
        # GET and HEAD share representation selection and conditional requests.
        path = self.translate_path(self.path)
        if path.endswith("/") and os.path.isdir(path):
            path = os.path.join(path, "index.html")
        if not path.lower().endswith(_TEXT_EXTENSIONS) or "Range" in self.headers:
            return super().send_head()
        try:
            info = os.stat(path)
            if not stat.S_ISREG(info.st_mode) or info.st_size > 4 * 1024 * 1024:
                return super().send_head()
            compressed = info.st_size >= 1024 and _accepts_gzip(self.headers.get("Accept-Encoding", ""))
            etag = f'W/"{info.st_mtime_ns:x}-{info.st_size:x}-{int(compressed)}"'
            tags = self.headers.get("If-None-Match", "")
            if any(tag.strip() in (etag, "*") for tag in tags.split(",")):
                self.send_response(304)
                self.send_header("Vary", "Accept-Encoding")
                self.send_header("ETag", etag)
                self.end_headers()
                return None
            if compressed:
                body = _gzip_asset(path, info.st_mtime_ns, info.st_size)
                source, size = io.BytesIO(body), len(body)
            else:
                source, size = open(path, "rb"), info.st_size
        except OSError:
            return super().send_head()
        try:
            self.send_response(200)
            self.send_header("Vary", "Accept-Encoding")
            self.send_header("ETag", etag)
            self.send_header("Content-Type", self.guess_type(path))
            self.send_header("Last-Modified", self.date_time_string(info.st_mtime))
            if compressed:
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(size))
            self.end_headers()
            return source
        except OSError:
            source.close()
            raise

    def do_POST(self):
        parsed = urllib.parse.urlsplit(self.path or "/")
        if parsed.path == "/api/transcribe/cancel":
            with _JOB_LOCK:
                state = _JOBS.get(_job_key(parsed))
                if state is not None:
                    state["cancelled"] = True
            self._send_json(200, {"found": state is not None})
            return
        if parsed.path != "/api/transcribe":
            self._send_json(404, {"error": "Not found"})
            return
        if _local_transcriber is None:
            self._send_json(503, {"error": "本地音频转谱模块未就绪"})
            return
        result = None
        key = _job_key(parsed)
        state = {"percent": 1, "text": "排队等待分析"}
        if key:
            with _JOB_LOCK:
                if key in _JOBS:
                    self._send_json(409, {"error": "任务已存在"})
                    return
                _JOBS[key] = state

        def report(percent=None, text=None):
            with _JOB_LOCK:
                if state.get("cancelled"):
                    raise _local_transcriber.TranscriptionCancelled()
                if percent is not None and percent >= state["percent"]:
                    state.update(percent=percent, text=text)

        try:
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0:
                self._send_json(400, {"error": "音频数据为空"})
                return
            if length > MAX_AUDIO_UPLOAD_BYTES:
                self._send_json(413, {"error": "音频文件超过 35 MB 上限，请裁切或压缩后重试"})
                return
            audio_bytes = self.rfile.read(length)
            if len(audio_bytes) < length:
                return  # Client aborted upload mid-stream
            qs = urllib.parse.parse_qs(parsed.query)
            hdr_name = self.headers.get("X-Filename")
            filename = urllib.parse.unquote(hdr_name) if hdr_name else qs.get("filename", ["audio.mp3"])[0]
            mode = qs.get("mode", ["auto"])[0]
            inst = qs.get("inst", ["piano"])[0]
            preset = qs.get("preset", [""])[0] or None
            onset = self._parse_float_param(qs, "onset", 0.50)
            frame = self._parse_float_param(qs, "frame", 0.30)
            min_ms = self._parse_float_param(qs, "minMs", 65.0)
            while not _TRANSCRIBE_SEM.acquire(timeout=.4):
                report()
            try:
                result = _local_transcriber.run_job(report,
                    audio_bytes,
                    filename=filename,
                    mode=mode,
                    target_inst=inst,
                    include_drums=qs.get("drums", ["0"])[0] == "1",
                    onset_thresh=onset,
                    frame_thresh=frame,
                    min_note_ms=min_ms,
                    preset=preset,
                    song_mode=qs.get("song", ["full"])[0],
                )
            finally:
                _TRANSCRIBE_SEM.release()
        except _local_transcriber.TranscriptionCancelled:
            self._send_json(409, {"error": "分析已取消"})
            return
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as exc:
            self._send_json(500, {"error": f"音频转谱失败: {exc}"})
            return
        finally:
            if key:
                with _JOB_LOCK:
                    _JOBS.pop(key, None)
        self._send_json(200, result)

    def end_headers(self):
        path = (self.path or "").split("?", 1)[0].lower()
        if self._last_response_code >= 400:
            self.send_header("Cache-Control", "no-store")
        elif path.endswith("/") or path.endswith(_TEXT_EXTENSIONS):
            self.send_header("Cache-Control", "no-cache")
        elif path.endswith((".glb", ".mp3", ".mid", ".midi", ".wasm", ".bin", ".onnx", ".png")):
            self.send_header("Cache-Control", "public, max-age=86400")
        super().end_headers()

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def log_message(self, format, *args):
        pass


class ThreadingWorkshopServer(http.server.ThreadingHTTPServer):
    # Browser module loading and offline caching can overlap across tabs.
    # The default backlog of 5 can reject connections during a CPU-bound job.
    request_queue_size = 96
    allow_reuse_address = True
    daemon_threads = True


def get_lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def main():
    args = sys.argv[1:]
    lan_mode = "--lan" in args
    pos_args = [a for a in args if not a.startswith("-")]
    port = int(pos_args[0]) if pos_args else 19001
    host = "0.0.0.0" if lan_mode else "127.0.0.1"
    handler = functools.partial(WorkshopHandler, directory=ROOT)
    try:
        server = ThreadingWorkshopServer((host, port), handler)
    except OSError as exc:
        print(f"启动失败：端口 {port} 已被占用或无法绑定（{exc}）。请换用其他端口重试。", file=sys.stderr, flush=True)
        sys.exit(1)
    print(f"Serving {ROOT} on http://127.0.0.1:{port}/", flush=True)
    if lan_mode:
        print(f"LAN preview URL: http://{get_lan_ip()}:{port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
