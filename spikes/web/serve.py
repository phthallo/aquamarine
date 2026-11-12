"""Static server for the web spike.

Serves www/ under /app/, falls back to index.html for any other /app/ path
(per-screen URLs), and serves the precompressed .br or .gz file when the
browser accepts it, as a production CDN would.

    python3 serve.py [port] [--no-compression]
"""

import http.server
import mimetypes
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "www")
COMPRESS = "--no-compression" not in sys.argv
PORT = next((int(a) for a in sys.argv[1:] if a.isdigit()), 8765)
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".js")


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        if path == "/" or not path.startswith("/app"):
            self.send_response(302)
            self.send_header("Location", "/app/")
            self.end_headers()
            return
        rel = os.path.normpath(path[len("/app"):].lstrip("/")) if path != "/app" else ""
        file = os.path.join(ROOT, rel)
        if rel in ("", ".") or rel.startswith("..") or not os.path.isfile(file):
            file = os.path.join(ROOT, "index.html")
        ctype = mimetypes.guess_type(file)[0] or "application/octet-stream"
        accept = self.headers.get("Accept-Encoding", "")
        encoding = None
        if COMPRESS and not file.endswith((".html", ".ttf")):
            for enc, ext in (("br", ".br"), ("gzip", ".gz")):
                if enc in accept and os.path.isfile(file + ext):
                    file, encoding = file + ext, enc
                    break
        with open(file, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if encoding:
            self.send_header("Content-Encoding", encoding)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
