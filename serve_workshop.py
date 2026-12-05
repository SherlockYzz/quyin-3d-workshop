"""Resilient multi-threaded static server for QuYin 3D Instrument Workshop."""
import functools
import http.server
import mimetypes
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))

mimetypes.add_type("model/gltf-binary", ".glb")
mimetypes.add_type("text/javascript; charset=utf-8", ".js")
mimetypes.add_type("text/javascript; charset=utf-8", ".mjs")
mimetypes.add_type("audio/midi", ".mid")
mimetypes.add_type("audio/midi", ".midi")
mimetypes.add_type("audio/mpeg", ".mp3")


class WorkshopHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        path = (self.path or "").split("?", 1)[0].lower()
        if path == "/" or path.endswith((".html", ".js", ".mjs", ".css")):
            self.send_header("Cache-Control", "no-store")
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


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 19001
    handler = functools.partial(WorkshopHandler, directory=ROOT)
    server = ThreadingWorkshopServer(("127.0.0.1", port), handler)
    print(f"Serving {ROOT} on http://127.0.0.1:{port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
