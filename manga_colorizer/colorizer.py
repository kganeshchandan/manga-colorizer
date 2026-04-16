import logging
import os
import sys
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Optional

import numpy as np
import torch
from PIL import Image

logger = logging.getLogger(__name__)

WEIGHTS_DIR = Path(__file__).parent / "models"
GENERATOR_ZIP = WEIGHTS_DIR / "generator.zip"

VENDOR_DIR = Path(__file__).parent / "vendor" / "manga-colorization-v2"


def _ensure_vendor_on_path():
    vendor_str = str(VENDOR_DIR)
    if vendor_str not in sys.path:
        sys.path.insert(0, vendor_str)


@contextmanager
def _vendor_cwd():
    """Temporarily change CWD to the vendor directory (denoiser uses relative paths)."""
    old = os.getcwd()
    try:
        os.chdir(VENDOR_DIR)
        yield
    finally:
        os.chdir(old)


class MangaColorizer:
    def __init__(self, device: str = "auto"):
        if device == "auto":
            self.device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            self.device = device
        self._colorizator = None  # type: Optional[object]
        self._lock = threading.Lock()
        logger.info("MangaColorizer will use device: %s", self.device)

    @property
    def model(self):
        """Expose internal model for health-check compatibility."""
        return self._colorizator

    def load(self):
        """Load the vendored MangaColorizator with pre-downloaded weights."""
        if not GENERATOR_ZIP.exists():
            raise FileNotFoundError(
                f"Generator weights not found at {GENERATOR_ZIP}. "
                "Please download from: "
                "https://drive.google.com/file/d/1qmxUEKADkEM4iYLp1fpPLLKnfZ6tcF-t"
            )

        _ensure_vendor_on_path()
        from colorizator import MangaColorizator  # noqa: PLC0415

        with self._lock:
            with _vendor_cwd():
                self._colorizator = MangaColorizator(
                    device=self.device,
                    generator_path=str(GENERATOR_ZIP),
                )
        logger.info("MangaColorizator loaded successfully (device=%s).", self.device)

    def _preprocess_image(self, image: Image.Image, size: int) -> tuple[np.ndarray, tuple[int, int]]:
        _ensure_vendor_on_path()
        from utils.utils import resize_pad  # noqa: PLC0415

        img_np = np.array(image.convert("RGB"), dtype=np.float32) / 255.0
        resized_np, vendor_pad = resize_pad(img_np, size=size)
        return resized_np, vendor_pad

    def colorize_batch(self, images: list[Image.Image], size: int = 576) -> list[Image.Image]:
        """
        Colorize multiple manga panels in a single backend call.

        Each image is resized with the vendor preprocessing, then padded to the
        largest tensor shape in the request so we can stack them into one GPU batch.
        """
        if self._colorizator is None:
            raise RuntimeError("Model not loaded. Call load() first.")
        if not images:
            return []

        preprocessed = []
        for image in images:
            resized_np, vendor_pad = self._preprocess_image(image, size)
            preprocessed.append(
                {
                    "image": resized_np,
                    "vendor_pad": vendor_pad,
                    "shape": resized_np.shape[:2],
                }
            )

        max_height = max(item["shape"][0] for item in preprocessed)
        max_width = max(item["shape"][1] for item in preprocessed)

        tensors = []
        for item in preprocessed:
            img_np = item["image"]
            extra_pad = (
                max_height - item["shape"][0],
                max_width - item["shape"][1],
            )
            item["extra_pad"] = extra_pad
            if extra_pad != (0, 0):
                img_np = np.pad(
                    img_np,
                    ((0, extra_pad[0]), (0, extra_pad[1]), (0, 0)),
                    mode="maximum",
                )
            tensors.append(torch.from_numpy(np.transpose(img_np, (2, 0, 1))).float())

        batched_images = torch.stack(tensors).to(self.device)
        batched_hints = torch.zeros(
            len(tensors),
            4,
            max_height,
            max_width,
            dtype=torch.float32,
            device=self.device,
        )

        with self._lock:
            with torch.no_grad():
                fake_color, _ = self._colorizator.colorizer(
                    torch.cat([batched_images, batched_hints], 1)
                )
                outputs = fake_color.detach().cpu()

        results = []
        for idx, item in enumerate(preprocessed):
            result_np = outputs[idx].permute(1, 2, 0).numpy() * 0.5 + 0.5
            result_np = result_np[: item["shape"][0], : item["shape"][1]]

            pad_h, pad_w = item["vendor_pad"]
            if pad_h:
                result_np = result_np[:-pad_h]
            if pad_w:
                result_np = result_np[:, :-pad_w]

            result_uint8 = (result_np * 255.0).clip(0, 255).astype(np.uint8)
            results.append(Image.fromarray(result_uint8, mode="RGB"))

        return results

    def colorize(self, image: Image.Image, size: int = 576) -> Image.Image:
        """
        Colorize a single manga panel.

        Args:
            image: PIL Image (grayscale or RGB)
            size: Inference resolution (must be divisible by 32). Default 576.
        Returns:
            PIL Image (RGB, colorized)
        """
        return self.colorize_batch([image], size=size)[0]
