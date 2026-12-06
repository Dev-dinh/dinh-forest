# Optional Local ONNX OCR Sidecar (`~120 MB`, 0 MB by Default)

Dinhtree ships with **zero** bundled ML models. When a PDF contains complex rasterized or vector-drawn equations (`![Equation](...)`) or complex unparseable image tables (`![Table](...)`), you can optionally run this lightweight local ONNX microservice so Dinhtree upgrades them cleanly to editable KaTeX LaTeX (`$$...$$`) and structured HTML `<table>` blocks on import.

## 1. Install (CPU-only ONNX, ~120 MB weights on first run)

```bash
uv venv .venv-ocr
source .venv-ocr/bin/activate
uv pip install rapid-latex-ocr rapid-table rapidocr-onnxruntime onnxruntime pillow numpy
```

Or with standard `pip`:

```bash
python3 -m venv .venv-ocr
source .venv-ocr/bin/activate
pip install rapid-latex-ocr rapid-table rapidocr-onnxruntime onnxruntime pillow numpy
```

## 2. Start the Local Sidecar

```bash
python3 scripts/local-ocr-server/server.py --host 127.0.0.1 --port 8765
```

## 3. Enable in Zotero (`about:config` / Config Editor)

1. Open Zotero **Settings -> Advanced -> Config Editor**.
2. Create / toggle boolean preference:
   - `extensions.mktero.localOcr.enabled` = `true`
3. Optional URL preference (default):
   - `extensions.mktero.localOcr.url` = `http://127.0.0.1:8765`

If the sidecar is offline or disabled, Dinhtree checks `GET /health` with a `250 ms` timeout (cached 30 s) and seamlessly keeps high-DPI PNG / vector SVG output without blocking reading.
