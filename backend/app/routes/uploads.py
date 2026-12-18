"""Shared upload handling for the image endpoints.

Every detection route accepts the same thing — one multipart image — and has
to reject the same bad inputs. Doing it in one place keeps the limits and
the error messages identical across /detect, /detect-tray, and /analyze.
"""
import asyncio
from contextlib import asynccontextmanager

from fastapi import HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

from app.inference.detector import Detector, InvalidImageError
from app.logging_config import get_logger

logger = get_logger(__name__)

# Limit file size so the server isn't taken down by a huge upload.
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB

# Inference runs one frame at a time per model. When a whole class streams
# frames at once, requests beyond this many in flight wait at most
# QUEUE_WAIT_SECONDS and then get a 503, which the headset treats as "check
# on device", instead of piling up until the server runs out of memory.
MAX_IN_FLIGHT = 8
QUEUE_WAIT_SECONDS = 10.0
_in_flight = asyncio.Semaphore(MAX_IN_FLIGHT)


async def read_image_upload(image: UploadFile) -> bytes:
    """Validate an uploaded image and return its bytes.

    Raises 400 for a non-image or empty upload and 413 for an oversized one.
    """
    if not image.content_type or not image.content_type.startswith("image/"):
        logger.warning("Rejected upload with content type: %s", image.content_type)
        raise HTTPException(
            status_code=400,
            detail=f"Expected an image upload, got {image.content_type}",
        )

    # Read one byte past the limit rather than the whole upload: a 2 GB
    # "image" is refused without ever being held in memory.
    image_bytes = await image.read(MAX_FILE_SIZE_BYTES + 1)
    if not image_bytes:
        raise HTTPException(status_code=400, detail="Uploaded image is empty.")
    if len(image_bytes) > MAX_FILE_SIZE_BYTES:
        logger.warning("Rejected oversized upload (over %d bytes)", MAX_FILE_SIZE_BYTES)
        raise HTTPException(
            status_code=413,
            detail=f"Image too large (max {MAX_FILE_SIZE_BYTES} bytes)",
        )
    return image_bytes


@asynccontextmanager
async def inference_slot():
    """Hold one of the MAX_IN_FLIGHT inference places, or answer 503."""
    try:
        await asyncio.wait_for(_in_flight.acquire(), timeout=QUEUE_WAIT_SECONDS)
    except asyncio.TimeoutError:
        logger.warning("Detection queue full; asked the headset to check on device")
        raise HTTPException(status_code=503, detail="The server is busy. Checking on the headset instead.",
                            headers={"Retry-After": "5"}) from None
    try:
        yield
    finally:
        _in_flight.release()


async def run_detector(model: Detector, image_bytes: bytes) -> dict:
    """Run blocking YOLO inference in a worker thread so the event loop stays
    responsive, and turn an undecodable image into a 400 instead of a 500."""
    async with inference_slot():
        try:
            return await run_in_threadpool(model.detect, image_bytes)
        except InvalidImageError as e:
            logger.warning("Rejected undecodable image: %s", e)
            raise HTTPException(status_code=400, detail="Could not read that image.") from e
