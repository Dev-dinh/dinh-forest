#!/usr/bin/env python3
"""Optional lightweight local ONNX OCR server for Dinhtree Zotero Reader.

Dependencies (~120 MB ONNX weights downloaded on first use):
  pip install rapid-latex-ocr rapid-table onnxruntime pillow numpy
"""

import argparse
import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY_BYTES = 16 * 1024 * 1024

_LOCK = threading.Lock()
_LATEX_OCR = None
_TABLE_OCR = None


def get_latex_ocr():
    global _LATEX_OCR
    if _LATEX_OCR is None:
        with _LOCK:
            if _LATEX_OCR is None:
                from rapid_latex_ocr import LatexOCR
                _LATEX_OCR = LatexOCR()
    return _LATEX_OCR


def get_table_ocr():
    global _TABLE_OCR
    if _TABLE_OCR is None:
        with _LOCK:
            if _TABLE_OCR is None:
                from rapid_table import RapidTable
                try:
                    from rapidocr_onnxruntime import RapidOCR
                    _TABLE_OCR = (RapidTable(), RapidOCR())
                except ImportError:
                    _TABLE_OCR = (RapidTable(), None)
    return _TABLE_OCR


class LocalOcrHandler(BaseHTTPRequestHandler):
    server_version = "DinhtreeLocalOCR/1.0"

    def log_message(self, format, *args):
        return

    def _send_json(self, status_code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_png_bytes(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length <= 0 or length > MAX_BODY_BYTES:
            return None
        return self.rfile.read(length)

    def do_GET(self):
        if self.path.rstrip("/") == "/health":
            self._send_json(200, {"ok": True, "service": "dinhtree-local-ocr"})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0].rstrip("/")
        if path not in ("/ocr/equation", "/ocr/table"):
            self._send_json(404, {"error": "Not found"})
            return
        png_bytes = self._read_png_bytes()
        if not png_bytes:
            self._send_json(400, {"error": "Missing or invalid PNG payload"})
            return
        try:
            if path == "/ocr/equation":
                model = get_latex_ocr()
                result, _ = model(png_bytes)
                latex = str(result or "").strip()
                self._send_json(200, {"latex": latex})
                return

            table_engine, ocr_engine = get_table_ocr()
            import numpy as np
            from PIL import Image

            img = np.array(Image.open(io.BytesIO(png_bytes)).convert("RGB"))
            ocr_result = None
            if ocr_engine is not None:
                ocr_result, _ = ocr_engine(img)
            res = table_engine(img, ocr_result)
            html = getattr(res, "pred_html", None)
            if html is None and isinstance(res, tuple):
                html = res[0]
            self._send_json(200, {"html": str(html or "").strip()})
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})


def main():
    parser = argparse.ArgumentParser(description="Dinhtree optional local ONNX OCR server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), LocalOcrHandler)
    print(f"Dinhtree local ONNX OCR server listening on http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
