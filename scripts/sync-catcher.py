#!/usr/bin/env python3
"""Throwaway HTTP catcher for the sync end-to-end test.

Listens for POSTs from the example app's native sync uploader and
appends one JSON line per request to a log file: the received body,
the method, and the headers that matter. Nothing leaves the machine;
it binds the loopback-facing interface the emulator reaches as
10.0.2.2.

Usage:
    python3 scripts/sync-catcher.py --port 8765 --out sync-catcher.log
"""

import argparse
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def make_handler(out_path):
    class CatcherHandler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length).decode("utf-8", "replace")
            record = {
                "method": self.command,
                "path": self.path,
                "authorization": self.headers.get("Authorization"),
                "content_type": self.headers.get("Content-Type"),
                "body": body,
            }
            with open(out_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(record) + "\n")
            payload = b"{}"
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        do_PUT = do_POST

    return CatcherHandler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("0.0.0.0", args.port), make_handler(args.out))
    print(f"sync catcher listening on 0.0.0.0:{args.port}, logging to {args.out}",
          flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.shutdown()
        sys.exit(0)


if __name__ == "__main__":
    main()
