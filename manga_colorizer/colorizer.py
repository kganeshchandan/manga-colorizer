import logging
import os
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Optional

import numpy as np
import torch
from PIL import Image

logger = logging.getLogger(__name__)

WEIGHTS_DIR = Path(__file__).parent / "models"
GENERATOR_ZIP = WEIGHTS_DIR / "generator.zip"

# Path to the vendored manga-colorization-v2 repo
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
        from colorizator import MangaColorizator  # noqa: PLC0415  (vendor import)

        with _vendor_cwd():
            self._colorizator = MangaColorizator(
                device=self.device,
                generator_path=str(GENERATOR_ZIP),
            )
        logger.info("MangaColorizator loaded successfully (device=%s).", self.device)

    def colorize(self, image: Image.Image, size: int = 576) -> Image.Image:
        """
        Colorize a B&W manga panel.

        Args:
            image: PIL Image (grayscale or RGB)
            size:  Inference resolution (must be divisible by 32). Default 576.
        Returns:
            PIL Image (RGB, colorized)
        """
        if self._colorizator is None:
            raise RuntimeError("Model not loaded. Call load() first.")

        # Convert PIL → numpy float32 [0,1] as expected by the vendor code
        img_np = np.array(image.convert("RGB"), dtype=np.float32) / 255.0

        self._colorizator.set_image(img_np, size=size, apply_denoise=False)
        result_np = self._colorizator.colorize()  # numpy float32 H×W×3 in [0,1]

        result_uint8 = (result_np * 255.0).clip(0, 255).astype(np.uint8)
        return Image.fromarray(result_uint8, mode="RGB")
