import asyncio
import base64
import io
import json
import logging
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict

import httpx
from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from PIL import Image

from .colorizer import MangaColorizer

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="Manga Colorizer API", version="1.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["POST", "GET"],
    allow_headers=["*"],
)

_jobs: Dict[str, Dict[str, Any]] = {}
_executor = ThreadPoolExecutor(max_workers=2)
_CHAPTER_BATCH_SIZE = 6


@app.on_event("startup")
async def startup():
    app.state.colorizer = MangaColorizer(device="auto")
    loop = asyncio.get_event_loop()
    await loop.run_in_executor(_executor, app.state.colorizer.load)
    logger.info("Model loaded and ready.")


@app.get("/health")
async def health():
    ready = hasattr(app.state, "colorizer") and app.state.colorizer.model is not None
    return {"status": "ok" if ready else "loading", "model_ready": ready}


def _allowed(filename: str) -> bool:
    return filename.lower().rsplit(".", 1)[-1] in {"png", "jpg", "jpeg", "webp"}


def _encode_png(image: Image.Image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _run_colorize(colorizer: MangaColorizer, image_bytes: bytes) -> bytes:
    img = Image.open(io.BytesIO(image_bytes))
    result = colorizer.colorize(img)
    return _encode_png(result)


def _run_colorize_batch(colorizer: MangaColorizer, image_bytes_list: list[bytes]) -> list[bytes]:
    images = [Image.open(io.BytesIO(image_bytes)) for image_bytes in image_bytes_list]
    results = colorizer.colorize_batch(images)
    return [_encode_png(result) for result in results]


def _normalize_headers(headers: dict[str, Any]) -> dict[str, str]:
    normalized = {}
    for key, value in headers.items():
        if value is None:
            continue
        normalized[str(key)] = str(value)
    return normalized


def _resolve_chapter_image_bytes(entries: list[dict[str, Any]], uploaded_files: dict[str, bytes]) -> tuple[list[dict[str, Any]], list[bytes]]:
    resolved_entries = []
    image_bytes_list = []

    with httpx.Client(follow_redirects=True, timeout=60.0) as client:
        for entry in entries:
            source = entry.get("source")
            try:
                if source == "upload":
                    upload_key = entry["upload_key"]
                    image_bytes = uploaded_files[upload_key]
                elif source == "url":
                    response = client.get(
                        entry["image_url"],
                        headers=_normalize_headers(entry.get("headers", {})),
                    )
                    response.raise_for_status()
                    image_bytes = response.content
                else:
                    raise ValueError(f"Unsupported chapter source: {source}")
            except Exception as exc:
                resolved_entries.append(
                    {
                        "id": entry["id"],
                        "success": False,
                        "error": str(exc),
                    }
                )
                continue

            resolved_entries.append(entry)
            image_bytes_list.append(image_bytes)

    return resolved_entries, image_bytes_list


def _run_colorize_chapter(
    colorizer: MangaColorizer,
    entries: list[dict[str, Any]],
    uploaded_files: dict[str, bytes],
) -> list[dict[str, Any]]:
    resolved_entries, image_bytes_list = _resolve_chapter_image_bytes(entries, uploaded_files)
    successful_entries = [entry for entry in resolved_entries if entry.get("success") is not False]

    if not successful_entries:
        return resolved_entries

    output_pngs: list[bytes] = []
    for idx in range(0, len(image_bytes_list), _CHAPTER_BATCH_SIZE):
        batch_bytes = image_bytes_list[idx: idx + _CHAPTER_BATCH_SIZE]
        output_pngs.extend(_run_colorize_batch(colorizer, batch_bytes))

    output_iter = iter(output_pngs)
    results = []
    for entry in resolved_entries:
        if entry.get("success") is False:
            results.append(entry)
            continue

        png_bytes = next(output_iter)
        results.append(
            {
                "id": entry["id"],
                "success": True,
                "image": base64.b64encode(png_bytes).decode("ascii"),
            }
        )

    return results


@app.post("/colorize", summary="Synchronous colorization")
async def colorize_sync(file: UploadFile = File(...)):
    if not _allowed(file.filename or ""):
        raise HTTPException(status_code=400, detail="Unsupported file type. Use PNG, JPG, or WebP.")

    image_bytes = await file.read()
    colorizer: MangaColorizer = app.state.colorizer

    loop = asyncio.get_event_loop()
    try:
        result_bytes = await loop.run_in_executor(_executor, _run_colorize, colorizer, image_bytes)
    except Exception as e:
        logger.exception("Colorization failed")
        raise HTTPException(status_code=500, detail=f"Colorization failed: {e}")

    return StreamingResponse(io.BytesIO(result_bytes), media_type="image/png")


@app.post("/colorize/batch", summary="Batch colorization")
async def colorize_batch(files: list[UploadFile] = File(...)):
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded.")

    for file in files:
        if not _allowed(file.filename or ""):
            raise HTTPException(status_code=400, detail="Unsupported file type. Use PNG, JPG, or WebP.")

    image_bytes_list = [await file.read() for file in files]
    colorizer: MangaColorizer = app.state.colorizer

    loop = asyncio.get_event_loop()
    try:
        result_bytes_list = await loop.run_in_executor(_executor, _run_colorize_batch, colorizer, image_bytes_list)
    except Exception as e:
        logger.exception("Batch colorization failed")
        raise HTTPException(status_code=500, detail=f"Batch colorization failed: {e}")

    return JSONResponse({"images": [base64.b64encode(item).decode("ascii") for item in result_bytes_list]})


@app.post("/colorize/chapter", summary="Chapter-level colorization")
async def colorize_chapter(
    manifest: str = Form(...),
    files: list[UploadFile] = File(default=[]),
):
    try:
        payload = json.loads(manifest)
        entries = payload["entries"]
        if not isinstance(entries, list):
            raise ValueError("Manifest entries must be a list.")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid chapter manifest: {exc}")

    uploaded_files: dict[str, bytes] = {}
    for file in files:
        if not _allowed(file.filename or ""):
            raise HTTPException(status_code=400, detail="Unsupported file type. Use PNG, JPG, or WebP.")
        uploaded_files[file.filename] = await file.read()

    colorizer: MangaColorizer = app.state.colorizer
    loop = asyncio.get_event_loop()
    try:
        results = await loop.run_in_executor(_executor, _run_colorize_chapter, colorizer, entries, uploaded_files)
    except Exception as e:
        logger.exception("Chapter colorization failed")
        raise HTTPException(status_code=500, detail=f"Chapter colorization failed: {e}")

    return JSONResponse({"results": results})


def _background_colorize(job_id: str, colorizer: MangaColorizer, image_bytes: bytes):
    try:
        result = _run_colorize(colorizer, image_bytes)
        _jobs[job_id] = {"status": "done", "result": result, "error": None}
    except Exception as e:
        _jobs[job_id] = {"status": "error", "result": None, "error": str(e)}


@app.post("/colorize/async", summary="Asynchronous colorization - returns job_id")
async def colorize_async(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
):
    if not _allowed(file.filename or ""):
        raise HTTPException(status_code=400, detail="Unsupported file type. Use PNG, JPG, or WebP.")

    image_bytes = await file.read()
    job_id = str(uuid.uuid4())
    _jobs[job_id] = {"status": "pending", "result": None, "error": None}

    colorizer: MangaColorizer = app.state.colorizer
    background_tasks.add_task(_background_colorize, job_id, colorizer, image_bytes)
    return JSONResponse({"job_id": job_id, "status": "pending"})


@app.get("/colorize/{job_id}", summary="Poll async job status / retrieve result")
async def get_job(job_id: str):
    job = _jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    if job["status"] == "done":
        return StreamingResponse(io.BytesIO(job["result"]), media_type="image/png")
    if job["status"] == "error":
        raise HTTPException(status_code=500, detail=job["error"])
    return JSONResponse({"job_id": job_id, "status": job["status"]})
