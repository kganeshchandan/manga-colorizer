import asyncio
import base64
import io
import logging
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict

from fastapi import BackgroundTasks, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from PIL import Image

from .colorizer import MangaColorizer

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="Manga Colorizer API", version="1.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["POST", "GET"],
    allow_headers=["*"],
)

_jobs: Dict[str, Dict[str, Any]] = {}
_executor = ThreadPoolExecutor(max_workers=2)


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


def _run_colorize(colorizer: MangaColorizer, image_bytes: bytes) -> bytes:
    img = Image.open(io.BytesIO(image_bytes))
    result = colorizer.colorize(img)
    buf = io.BytesIO()
    result.save(buf, format="PNG")
    return buf.getvalue()


def _run_colorize_batch(colorizer: MangaColorizer, image_bytes_list: list[bytes]) -> list[bytes]:
    images = [Image.open(io.BytesIO(image_bytes)) for image_bytes in image_bytes_list]
    results = colorizer.colorize_batch(images)

    encoded_results = []
    for result in results:
        buf = io.BytesIO()
        result.save(buf, format="PNG")
        encoded_results.append(buf.getvalue())
    return encoded_results


@app.post("/colorize", summary="Synchronous colorization")
async def colorize_sync(file: UploadFile = File(...)):
    """
    Upload a B&W manga panel image and receive the colorized PNG immediately.
    Blocks until inference is complete (5-60s depending on hardware).
    """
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
    """
    Upload multiple manga panels and receive their colorized PNGs as base64 strings.
    """
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded.")

    for file in files:
        if not _allowed(file.filename or ""):
            raise HTTPException(status_code=400, detail="Unsupported file type. Use PNG, JPG, or WebP.")

    image_bytes_list = [await file.read() for file in files]
    colorizer: MangaColorizer = app.state.colorizer

    loop = asyncio.get_event_loop()
    try:
        result_bytes_list = await loop.run_in_executor(
            _executor,
            _run_colorize_batch,
            colorizer,
            image_bytes_list,
        )
    except Exception as e:
        logger.exception("Batch colorization failed")
        raise HTTPException(status_code=500, detail=f"Batch colorization failed: {e}")

    return JSONResponse(
        {
            "images": [
                base64.b64encode(result_bytes).decode("ascii")
                for result_bytes in result_bytes_list
            ]
        }
    )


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
    """
    Submit a colorization job. Returns a job_id to poll for the result.
    """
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
    """
    - status=pending: still processing
    - status=done: returns colorized PNG image
    - status=error: returns error detail
    """
    job = _jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    if job["status"] == "done":
        return StreamingResponse(io.BytesIO(job["result"]), media_type="image/png")
    if job["status"] == "error":
        raise HTTPException(status_code=500, detail=job["error"])
    return JSONResponse({"job_id": job_id, "status": job["status"]})
