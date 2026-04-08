(function () {
  'use strict';

  const MIN_SIZE = 100;
  const processedEls = new WeakSet();
  let autoColorize = false;

  // ── Read image → base64 ──────────────────────────────────────────────────────
  // Strategy:
  //  - blob:/data: URLs  → canvas (same-origin blobs don't taint canvas; blob may be
  //                         revoked by the time we fetch, but img element is already decoded)
  //  - http/https URLs   → let background service worker fetch (handles CDN cookies/referer)

  function imgToBase64ViaCanvas(img) {
    const canvas = document.createElement('canvas');
    canvas.width  = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // throws SecurityError if tainted (cross-origin http image); safe for same-origin blobs
    return canvas.toDataURL('image/png').split(',')[1];
  }

  function imgToBase64(img) {
    if (img.src.startsWith('blob:') || img.src.startsWith('data:')) {
      return imgToBase64ViaCanvas(img); // sync, returns string or throws
    }
    return null; // regular URL — background will fetch it
  }

  // ── Colorize a single <img> (returns Promise) ────────────────────────────────

  async function colorizeImg(img, btn) {
    if (img.dataset.colorized === 'true') return;
    btn.textContent = '⏳';
    btn.disabled = true;

    let message;
    try {
      const base64 = imgToBase64(img); // sync: returns string or null
      message = base64
        ? { action: 'colorize', imageData: base64, referer: window.location.href }
        : { action: 'colorize', imageUrl: img.src, referer: window.location.href };
    } catch (e) {
      btn.textContent = '❌';
      btn.title = 'Read error: ' + e.message;
      btn.disabled = false;
      return;
    }

    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError || !response) {
          btn.textContent = '❌';
          btn.title = chrome.runtime.lastError?.message || 'No response';
          btn.disabled = false;
        } else if (response.success) {
          img.src = response.imageData;
          img.dataset.colorized = 'true';
          btn.textContent = '✅';
          chrome.runtime.sendMessage({ action: 'imageColorized' }).catch(() => {});
        } else {
          btn.textContent = '❌';
          btn.title = response.error || 'Unknown error';
          btn.disabled = false;
        }
        resolve();
      });
    });
  }

  // ── Colorize a single <canvas> (returns Promise) ─────────────────────────────

  function colorizeCanvas(canvas, btn) {
    if (canvas.dataset.colorized === 'true') return Promise.resolve();
    btn.textContent = '⏳';
    btn.disabled = true;

    let base64;
    try {
      base64 = canvas.toDataURL('image/png').split(',')[1];
    } catch (e) {
      btn.textContent = '🚫';
      btn.title = 'Canvas read blocked: ' + e.message;
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { action: 'colorize', imageData: base64, referer: window.location.href },
        (response) => {
          if (chrome.runtime.lastError || !response) {
            btn.textContent = '❌';
            btn.title = chrome.runtime.lastError?.message || 'No response';
            btn.disabled = false;
          } else if (response.success) {
            // Draw colorized result back onto the canvas
            const colorizedImg = new Image();
            colorizedImg.onload = () => {
              const ctx = canvas.getContext('2d');
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(colorizedImg, 0, 0, canvas.width, canvas.height);
              canvas.dataset.colorized = 'true';
              btn.textContent = '✅';
              chrome.runtime.sendMessage({ action: 'imageColorized' }).catch(() => {});
              resolve();
            };
            colorizedImg.onerror = () => { btn.textContent = '❌'; btn.disabled = false; resolve(); };
            colorizedImg.src = response.imageData;
          } else {
            btn.textContent = '❌';
            btn.title = response.error || 'Unknown error';
            btn.disabled = false;
            resolve();
          }
        }
      );
    });
  }

  // ── Inject overlay button on any element ─────────────────────────────────────

  function injectButton(el, onClickFn) {
    if (processedEls.has(el)) return;
    const w = el.tagName === 'IMG' ? el.naturalWidth  : el.width;
    const h = el.tagName === 'IMG' ? el.naturalHeight : el.height;
    if (w < MIN_SIZE || h < MIN_SIZE) return;

    processedEls.add(el);

    const parent = el.parentElement;
    let wrapper = el.closest('[data-mc-wrapper]');
    if (!wrapper) {
      wrapper = document.createElement('span');
      wrapper.setAttribute('data-mc-wrapper', '1');
      wrapper.style.cssText = 'position:relative;display:inline-block;';
      parent.insertBefore(wrapper, el);
      wrapper.appendChild(el);
    }

    const btn = document.createElement('button');
    btn.textContent = '🎨';
    btn.title = 'Colorize with Manga Colorizer';
    btn.setAttribute('data-mc-btn', '1');
    btn.style.cssText = `
      position:absolute;top:6px;right:6px;z-index:9999;
      background:rgba(0,0,0,0.65);color:#fff;border:none;border-radius:50%;
      width:32px;height:32px;font-size:16px;cursor:pointer;
      display:flex;align-items:center;justify-content:center;
      opacity:0;transition:opacity 0.2s;
    `;
    wrapper.addEventListener('mouseenter', () => { btn.style.opacity = '1'; });
    wrapper.addEventListener('mouseleave', () => { btn.style.opacity = '0'; });
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onClickFn(btn); });
    wrapper.appendChild(btn);

    // Auto-colorize immediately if mode is active
    if (autoColorize) onClickFn(btn);
  }

  function processImg(img) {
    if (processedEls.has(img)) return;
    injectButton(img, (btn) => colorizeImg(img, btn));
  }

  function processCanvas(canvas) {
    if (processedEls.has(canvas)) return;
    injectButton(canvas, (btn) => colorizeCanvas(canvas, btn));
  }

  // ── Scan page ─────────────────────────────────────────────────────────────────

  function scanPage() {
    document.querySelectorAll('img').forEach(img => {
      if (img.complete && img.naturalWidth >= MIN_SIZE) processImg(img);
      else img.addEventListener('load', () => processImg(img), { once: true });
    });
    document.querySelectorAll('canvas').forEach(canvas => {
      if (canvas.width >= MIN_SIZE && canvas.height >= MIN_SIZE) processCanvas(canvas);
    });
  }

  // ── MutationObserver ──────────────────────────────────────────────────────────

  const observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === 'IMG') {
          node.complete ? processImg(node) : node.addEventListener('load', () => processImg(node), { once: true });
        } else if (node.tagName === 'CANVAS') {
          // Canvas may not be drawn yet — observe attribute/size changes
          waitForCanvas(node);
        }
        node.querySelectorAll?.('img').forEach(img => {
          img.complete ? processImg(img) : img.addEventListener('load', () => processImg(img), { once: true });
        });
        node.querySelectorAll?.('canvas').forEach(canvas => waitForCanvas(canvas));
      }
      // Also catch canvas resize (page drawn after element created)
      for (const mutation2 of mutations) {
        if (mutation2.type === 'attributes' && mutation2.target.tagName === 'CANVAS') {
          processCanvas(mutation2.target);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['width', 'height'] });

  function waitForCanvas(canvas) {
    if (canvas.width >= MIN_SIZE && canvas.height >= MIN_SIZE) {
      processCanvas(canvas);
    } else {
      // Poll briefly until canvas has dimensions (page draws to it asynchronously)
      let tries = 0;
      const poll = setInterval(() => {
        if (canvas.width >= MIN_SIZE && canvas.height >= MIN_SIZE) {
          clearInterval(poll);
          processCanvas(canvas);
        } else if (++tries > 20) {
          clearInterval(poll);
        }
      }, 200);
    }
  }

  // ── Colorize-all logic ────────────────────────────────────────────────────────

  function triggerColorizeAll() {
    autoColorize = true; // auto-colorize future lazy-loaded elements too

    const imgs = [...document.querySelectorAll('img')]
      .filter(img => img.naturalWidth >= MIN_SIZE && img.naturalHeight >= MIN_SIZE && img.dataset.colorized !== 'true');
    const canvases = [...document.querySelectorAll('canvas')]
      .filter(c => c.width >= MIN_SIZE && c.height >= MIN_SIZE && c.dataset.colorized !== 'true');

    (async () => {
      for (const img of imgs) {
        const btn = img.closest('[data-mc-wrapper]')?.querySelector('[data-mc-btn]') || document.createElement('button');
        await colorizeImg(img, btn);
      }
      for (const canvas of canvases) {
        const btn = canvas.closest('[data-mc-wrapper]')?.querySelector('[data-mc-btn]') || document.createElement('button');
        await colorizeCanvas(canvas, btn);
      }
    })();

    return imgs.length + canvases.length;
  }

  // ── DOM event (from popup via executeScript) ──────────────────────────────────

  document.addEventListener('mc:colorizeAll', () => triggerColorizeAll());

  // ── Chrome message listener (fallback) ───────────────────────────────────────

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'colorizeAll') {
      sendResponse({ count: triggerColorizeAll() });
      return true;
    }
    if (message.action === 'getStats') {
      const allImgs = [...document.querySelectorAll('img')].filter(i => i.naturalWidth >= MIN_SIZE && i.naturalHeight >= MIN_SIZE);
      const allCanvases = [...document.querySelectorAll('canvas')].filter(c => c.width >= MIN_SIZE && c.height >= MIN_SIZE);
      const total = allImgs.length + allCanvases.length;
      const colorized = [...allImgs, ...allCanvases].filter(e => e.dataset.colorized === 'true').length;
      sendResponse({ total, colorized });
      return true;
    }
  });

  // ── Init ──────────────────────────────────────────────────────────────────────

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanPage);
  else scanPage();

})();
