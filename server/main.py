from __future__ import annotations

import io
from datetime import date
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from .config import CLIENT_DIR
from .pdf_builder import build_deck_pdf
from .renderer import measure_card_text, render_card_image

app = FastAPI(title="YGO ProxyForge Local", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, Any]:
    """api counts the server's revisions that the app depends on (SERVER_API in
    js/pdf_server.js): raise both together when the app needs a route or a field of an answer that
    an older server lacks, so that a server started before an update is told apart."""
    return {"status": "ok", "engine": "python-pillow-reportlab", "api": 2}


@app.post("/api/render-card")
def api_render_card(payload: dict[str, Any]) -> Response:
    model = payload.get("model")
    if not isinstance(model, dict):
        raise HTTPException(status_code=400, detail="Missing 'model' object.")
    watermark = payload.get("watermark") or {}
    img = render_card_image(model, watermark)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(content=buf.getvalue(), media_type="image/png")


@app.post("/api/measure-text")
def api_measure_text(payload: dict[str, Any]) -> dict[str, Any]:
    """How the text boxes of each model print with the server's fonts (measure_card_text), so the
    app checks a PDF made here against this renderer's wrapping rather than the browser's."""
    models = payload.get("models")
    if not isinstance(models, list) or not all(isinstance(m, dict) for m in models):
        raise HTTPException(status_code=400, detail="Missing 'models' list.")
    return {"results": [measure_card_text(m) for m in models]}


@app.post("/api/export-pdf")
def api_export_pdf(payload: dict[str, Any]) -> Response:
    try:
        pdf_bytes = build_deck_pdf(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"PDF generation failed: {exc}") from exc

    filename = f"ygo-edison-proxies-{date.today().isoformat()}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


if CLIENT_DIR.exists():
    app.mount("/", StaticFiles(directory=str(CLIENT_DIR), html=True), name="client")
