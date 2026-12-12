"""Resilient multi-threaded static server for QuYin 3D Instrument Workshop."""
import functools
import http.server
import mimetypes
import os
import socket
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))

mimetypes.add_type("model/gltf-binary", ".glb")
mimetypes.add_type("text/javascript; charset=utf-8", ".js")
mimetypes.add_type("text/javascript; charset=utf-8", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("audio/midi", ".mid")
mimetypes.add_type("audio/midi", ".midi")
mimetypes.add_type("audio/mpeg", ".mp3")


class WorkshopHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        path = (self.path or "").split("?", 1)[0].lower()
        if path == "/" or path.endswith((".html", ".js", ".mjs", ".css")):
            self.send_header("Cache-Control", "no-store")
        elif path.endswith((".glb", ".mp3", ".mid", ".midi", ".wasm")):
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
    server = ThreadingWorkshopServer((host, port), handler)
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
