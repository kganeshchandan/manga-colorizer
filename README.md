# Manga Colorizer

Automatically colorize black & white manga panels in your browser using a locally-running AI model. No cloud, no API keys — everything runs on your machine.

## How it works

```
[Any manga website]
    └── Chrome Extension        ← detects panels, shows 🎨 button
            │
            ▼  (image data)
    FastAPI Server (localhost)  ← runs manga-colorization-v2 GAN on your GPU/CPU
            │
            ▼  (colorized PNG)
    Chrome Extension            ← replaces original B&W image in-place
```

## Requirements

- Python 3.10+
- [Miniconda](https://docs.conda.io/en/latest/miniconda.html) or Anaconda
- Chrome (or any Chromium-based browser)
- GPU recommended (NVIDIA CUDA) — CPU works but is slow (~60s/panel)

---

## Setup

### 1. Clone the repo

```bash
git clone --recurse-submodules https://github.com/kganeshchandan/manga-colorizer.git
cd manga-colorizer
```

> `--recurse-submodules` is required — it pulls the `manga-colorization-v2` model code automatically.

---

### 2. Create the Python environment

```bash
conda create -n manga_colorizer python=3.10 -y
conda activate manga_colorizer
pip install -r manga_colorizer/requirements.txt
pip install gdown opencv-python-headless
```

---

### 3. Download model weights

The AI model weights are not included in the repo (too large). Download them with `gdown`:

```bash
conda activate manga_colorizer

# Generator weights (~130MB) — the colorization model
gdown 1qmxUEKADkEM4iYLp1fpPLLKnfZ6tcF-t -O manga_colorizer/models/generator.zip

# Denoiser weights (~3.4MB) — optional but improves quality
mkdir -p manga_colorizer/vendor/manga-colorization-v2/denoising/models
gdown 161oyQcYpdkVdw8gKz_MA8RD-Wtg9XDp3 \
  -O manga_colorizer/vendor/manga-colorization-v2/denoising/models/net_rgb.pth
```

Or download manually from Google Drive and place them at the paths above:

| File | Google Drive link |
|------|-------------------|
| `generator.zip` | [Download](https://drive.google.com/file/d/1qmxUEKADkEM4iYLp1fpPLLKnfZ6tcF-t/view) |
| `net_rgb.pth` | [Download](https://drive.google.com/file/d/161oyQcYpdkVdw8gKz_MA8RD-Wtg9XDp3/view) |

---

### 4. Start the server

```bash
cd manga-colorizer   # must run from the repo root
conda activate manga_colorizer
uvicorn manga_colorizer.main:app --host 0.0.0.0 --port 8000
```

The server starts at `http://localhost:8000`. Model loads in ~10s on GPU, ~30s on CPU.

Verify it's ready:
```bash
curl http://localhost:8000/health
# {"status":"ok","model_ready":true}
```

> You need to keep this terminal running whenever you want to use the extension.

---

### 5. Load the Chrome extension

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (toggle in the top-right corner)
3. Click **Load unpacked**
4. Select the `manga_colorizer_extension/` folder inside this repo

The 🎨 icon will appear in your Chrome toolbar.

---

## Usage

### Every time you want to use it

1. Start the server (step 4 above)
2. Open Chrome and navigate to any manga site

### Colorizing panels

**Option A — Single panel:**
- Hover over any manga panel
- Click the **🎨** button that appears in the corner
- The panel is replaced with the colorized version in a few seconds

**Option B — Whole chapter at once:**
- Click the 🎨 toolbar icon to open the popup
- Check the green dot (server must be online)
- Click **"Colorize All Images"**
- Panels are colorized one by one — the ⏳ spinner moves through each panel
- Newly loaded panels (lazy-loaded as you scroll) are also colorized automatically

### Popup indicators

| Indicator | Meaning |
|-----------|---------|
| 🟢 Green dot | Server is running and model is ready |
| 🔴 Red dot | Server is offline — run `uvicorn ...` first |
| Images on page: N | How many panels were detected |
| Colorized: N | How many have been processed so far |

---

## Tested sites

| Site | Notes |
|------|-------|
| [MangaPlus](https://mangaplus.shueisha.co.jp) | ✅ Works — uses encrypted blob URLs, handled via canvas |
| [MangaKakalot](https://mangakakalot.gg) | ✅ Works — CDN images fetched with session cookies |
| Any site with `<img>` manga panels | ✅ Works |
| Sites using `<canvas>` rendering | ✅ Works |

---

## API (for developers)

The server can also be used directly without the extension:

| Endpoint | Method | Description |
|----------|--------|-------------|
| `GET /health` | — | Server + model status |
| `POST /colorize` | multipart/form-data | Upload image → get colorized PNG back (blocking) |
| `POST /colorize/async` | multipart/form-data | Submit job → get `job_id` |
| `GET /colorize/{job_id}` | — | Poll status / download result |

**Example:**
```bash
curl -X POST http://localhost:8000/colorize \
  -F "file=@panel.png" \
  --output colorized.png
```

Interactive docs available at `http://localhost:8000/docs` while the server is running.

---

## Model

Uses [manga-colorization-v2](https://github.com/qweasdd/manga-colorization-v2) by qweasdd — a GAN trained on a large, style-diverse manga corpus. Works on any manga series without series-specific fine-tuning (One Piece, Berserk, Demon Slayer, etc.).

---

## Project structure

```
manga-colorizer/
├── manga_colorizer/                  ← FastAPI server
│   ├── main.py                       ← API routes, startup, CORS
│   ├── colorizer.py                  ← model loading + inference
│   ├── requirements.txt
│   ├── models/                       ← put generator.zip here
│   └── vendor/manga-colorization-v2/ ← model code (git submodule)
│
└── manga_colorizer_extension/        ← Chrome extension
    ├── manifest.json                 ← MV3, permissions
    ├── content.js                    ← detects panels, injects buttons
    ├── page-bridge.js                ← MAIN world script for blob URL access
    ├── background.js                 ← service worker, relays to FastAPI
    ├── popup.html / popup.js         ← toolbar popup UI
    └── icons/
```

## License

MIT

---

## Disclaimer

This project was fully vibe coded using [Claude Code](https://claude.ai/code) — Anthropic's AI coding tool. Every file, from the FastAPI server to the Chrome extension, was written through a conversation with Claude. No line of code was written by hand.
