from __future__ import annotations

import io
import logging
from datetime import date
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from . import assets
from .config import CLIENT_DIR, AssetModeError, AssetPlanError, lossless_assets_available, normalize_asset_mode
from .pdf_builder import Job, PdfRequestError, build_deck_pdf, parse_job
from .renderer import (
    CompositionModelError,
    composition_sources,
    measure_card_text,
    prepare_source,
    render_card_image,
    validate_composition_model,
)

LOG = logging.getLogger("proxyforge")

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
    an older server lacks, so that a server started before an update is told apart.

    losslessAssets says whether the whole optional lossless pack is installed under ASSETS_DIR,
    checked anew on every call. It only informs: a request needs the files it draws and no others.
    capabilities names the model features this server draws, beyond those of API 2."""
    return {
        "status": "ok",
        "engine": "python-pillow-reportlab",
        "api": 3,
        "losslessAssets": lossless_assets_available(),
        "capabilities": {},
    }


def _asset_conflict(exc: AssetPlanError, job: Job | None = None) -> HTTPException:
    """409 for images that cannot be used as asked: no image or PDF is sent. A job also gets its
    identity and what failed, on which copies."""
    detail: dict[str, Any] = {"code": exc.code, "message": exc.message}
    if job:
        detail.update(jobId=job.job_id, attempt=job.attempt, issues=exc.issues)
    return HTTPException(status_code=409, detail=detail)


@app.post("/api/render-card")
def api_render_card(payload: dict[str, Any]) -> Response:
    model = payload.get("model")
    if not isinstance(model, dict):
        raise HTTPException(status_code=400, detail="Missing 'model' object.")
    watermark = payload.get("watermark") or {}
    try:
        asset_mode = normalize_asset_mode(payload.get("assetMode"))
        validate_composition_model(model)
        needed = assets.requirements([(composition_sources(model, watermark), [])], "none")
        images = assets.resolve_plan(needed, asset_mode, prepare_source)
        img = render_card_image(model, watermark, asset_mode, load=images.__getitem__)
    except (AssetModeError, CompositionModelError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except AssetPlanError as exc:
        raise _asset_conflict(exc) from exc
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
    job: Job | None = None
    try:
        job = parse_job(payload)
        pdf_bytes = build_deck_pdf(payload)
    except AssetPlanError as exc:
        raise _asset_conflict(exc, job) from exc
    except (PdfRequestError, AssetModeError, CompositionModelError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        # Raised by a library for a value it cannot use: its words stay in this log
        LOG.warning("PDF request rejected", exc_info=exc)
        raise HTTPException(status_code=400, detail="The PDF request has a value that cannot be used.") from exc
    except Exception as exc:
        LOG.error("PDF generation failed", exc_info=exc)
        detail = "PDF generation failed. The server window has the details."
        raise HTTPException(status_code=500, detail=detail) from exc

    filename = f"ygo-edison-proxies-{date.today().isoformat()}.pdf"
    headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
    if job:
        headers.update({"X-PF-Job": job.job_id, "X-PF-Attempt": str(job.attempt), "X-PF-Policy": job.policy})
    return Response(content=pdf_bytes, media_type="application/pdf", headers=headers)


if CLIENT_DIR.exists():
    app.mount("/", StaticFiles(directory=str(CLIENT_DIR), html=True), name="client")
