# Manga Colorizer

Automatically colorize black & white manga panels in your browser using a locally-running AI model.

![demo](https://i.imgur.com/placeholder.png)

## How it works

```
[Any manga website]
    └── Chrome Extension        ← detects panels, shows 🎨 button
            │
            ▼  (image data)
    FastAPI Server (localhost)  ← runs manga-colorization-v2 GAN on your GPU/CPU
            │
            ▼  (colorized PNG)
    Chrome Extension            ← replaces original image in-place
```

## Requirements

- Python 3.10+
- [Miniconda](https://docs.conda.io/en/latest/miniconda.html) or Anaconda
- Chrome (or any Chromium-based browser)
- GPU recommended (NVIDIA CUDA) — CPU works but is slow (~60s/panel)

## Setup

### 1. Clone the repo

```bash
git clone --recurse-submodules https://github.com/yourname/manga-colorizer.git
cd manga-colorizer
```

> The `--recurse-submodules` flag is required to pull the `manga-colorization-v2` model code.

### 2. Download model weights

Download the generator weights (~130MB) from Google Drive:

| File | Link | Destination |
|------|------|-------------|
| `generator.zip` | [Download](https://drive.google.com/file/d/1qmxUEKADkEM4iYLp1fpPLLKnfZ6tcF-t/view) | `manga_colorizer/models/generator.zip` |
| `net_rgb.pth` | [Download](https://drive.google.com/file/d/161oyQcYpdkVdw8gKz_MA8RD-Wtg9XDp3/view) | `manga_colorizer/vendor/manga-colorization-v2/denoising/models/net_rgb.pth` |

Or use `gdown`:
```bash
conda activate manga_colorizer  # (after step 3)
pip install gdown
gdown 1qmxUEKADkEM4iYLp1fpPLLKnfZ6tcF-t -O manga_colorizer/models/generator.zip
mkdir -p manga_colorizer/vendor/manga-colorization-v2/denoising/models
gdown 161oyQcYpdkVdw8gKz_MA8RD-Wtg9XDp3 -O manga_colorizer/vendor/manga-colorization-v2/denoising/models/net_rgb.pth
```

### 3. Set up the Python environment

```bash
conda create -n manga_colorizer python=3.10 -y
conda activate manga_colorizer
pip install -r manga_colorizer/requirements.txt
pip install gdown opencv-python-headless  # for weight download + image processing
```

### 4. Start the server

```bash
conda activate manga_colorizer
uvicorn manga_colorizer.main:app --host 0.0.0.0 --port 8000
```

The server starts at `http://localhost:8000`. On first run it will load the model (~10s on GPU).

Verify it's working:
```bash
curl http://localhost:8000/health
# {"status":"ok","model_ready":true}
```

### 5. Load the Chrome extension

1. Open Chrome → go to `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked**
4. Select the `manga_colorizer_extension/` folder

The 🎨 icon will appear in your toolbar.

## Usage

1. Make sure the FastAPI server is running (`uvicorn ...`)
2. Navigate to any manga reading site
3. Click the 🎨 toolbar icon → green dot = server ready
4. Either:
   - **Hover** over any manga panel → click the 🎨 button that appears
   - Click **"Colorize All Images"** in the popup to colorize all panels at once

Colorization runs one panel at a time. Each panel takes ~5–10s on GPU, ~30–60s on CPU.

## Tested sites

| Site | Works |
|------|-------|
| [MangaPlus](https://mangaplus.shueisha.co.jp) | ✅ |
| [MangaKakalot](https://mangakakalot.gg) | ✅ |
| Most sites with `<img>` manga panels | ✅ |

## API

The FastAPI server exposes:

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Server + model status |
| `/colorize` | POST | Sync colorization — upload image, get PNG back |
| `/colorize/async` | POST | Submit job, returns `job_id` |
| `/colorize/{job_id}` | GET | Poll job / retrieve result |

```bash
curl -X POST http://localhost:8000/colorize \
  -F "file=@panel.png" \
  --output colorized.png
```

## Model

Uses [manga-colorization-v2](https://github.com/qweasdd/manga-colorization-v2) by qweasdd — a GAN trained on a large general manga corpus. Works on any manga style without series-specific fine-tuning.

## License

MIT
