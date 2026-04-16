(function () {
  'use strict';

  const MIN_SIZE = 100;
  const MAX_PARALLEL_COLORIZATIONS = 3;
  const processedEls = new WeakSet();
  const pendingChapterRequests = new Map();
  let autoColorize = false;
  let currentProcessingMode = 'idle';
  let chapterModeActive = false;
  let activeColorizations = 0;
  const colorizeQueue = [];

  function runQueuedColorizations() {
    while (activeColorizations < MAX_PARALLEL_COLORIZATIONS && colorizeQueue.length > 0) {
      const task = colorizeQueue.shift();
      activeColorizations += 1;

      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          activeColorizations -= 1;
          runQueuedColorizations();
        });
    }
  }

  function enqueueColorization(task) {
    colorizeQueue.push(task);
    runQueuedColorizations();
  }

  function notifyImageColorized() {
    chrome.runtime.sendMessage({ action: 'imageColorized' }, () => {});
  }

  function setProcessingMode(mode) {
    currentProcessingMode = mode;
  }

  function imgToBase64ViaCanvas(img) {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  }

  function imgToBase64(img) {
    if (img.src.startsWith('blob:') || img.src.startsWith('data:')) {
      return imgToBase64ViaCanvas(img);
    }
    return null;
  }

  async function colorizeImg(img, btn) {
    if (img.dataset.colorized === 'true') return;
    if (!chapterModeActive) setProcessingMode('single');
    btn.textContent = '⏳';
    btn.disabled = true;

    let message;
    try {
      const base64 = imgToBase64(img);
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
          notifyImageColorized();
        } else {
          btn.textContent = '❌';
          btn.title = response.error || 'Unknown error';
          btn.disabled = false;
        }
        resolve();
      });
    });
  }

  function colorizeCanvas(canvas, btn) {
    if (canvas.dataset.colorized === 'true') return Promise.resolve();
    if (!chapterModeActive) setProcessingMode('single');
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
            const colorizedImg = new Image();
            colorizedImg.onload = () => {
              const ctx = canvas.getContext('2d');
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(colorizedImg, 0, 0, canvas.width, canvas.height);
              canvas.dataset.colorized = 'true';
              btn.textContent = '✅';
              notifyImageColorized();
              resolve();
            };
            colorizedImg.onerror = () => {
              btn.textContent = '❌';
              btn.disabled = false;
              resolve();
            };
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

  function prepareImgChapterEntry(img, btn, index) {
    if (img.dataset.colorized === 'true') return null;
    btn.textContent = '⏳';
    btn.disabled = true;
    const id = `img-${Date.now()}-${index}`;

    try {
      const base64 = imgToBase64(img);
      return {
        id,
        type: 'img',
        target: img,
        btn,
        request: base64
          ? { id, imageData: base64, referer: window.location.href }
          : { id, imageUrl: img.src, referer: window.location.href },
      };
    } catch (e) {
      btn.textContent = '❌';
      btn.title = 'Read error: ' + e.message;
      btn.disabled = false;
      return null;
    }
  }

  function prepareCanvasChapterEntry(canvas, btn, index) {
    if (canvas.dataset.colorized === 'true') return null;
    btn.textContent = '⏳';
    btn.disabled = true;
    const id = `canvas-${Date.now()}-${index}`;

    try {
      return {
        id,
        type: 'canvas',
        target: canvas,
        btn,
        request: {
          id,
          imageData: canvas.toDataURL('image/png').split(',')[1],
          referer: window.location.href,
        },
      };
    } catch (e) {
      btn.textContent = '🚫';
      btn.title = 'Canvas read blocked: ' + e.message;
      return null;
    }
  }

  function applyChapterSuccess(entry, imageData) {
    if (entry.type === 'img') {
      entry.target.src = `data:image/png;base64,${imageData}`;
      entry.target.dataset.colorized = 'true';
      entry.btn.textContent = '✅';
      notifyImageColorized();
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const colorizedImg = new Image();
      colorizedImg.onload = () => {
        const ctx = entry.target.getContext('2d');
        ctx.clearRect(0, 0, entry.target.width, entry.target.height);
        ctx.drawImage(colorizedImg, 0, 0, entry.target.width, entry.target.height);
        entry.target.dataset.colorized = 'true';
        entry.btn.textContent = '✅';
        notifyImageColorized();
        resolve();
      };
      colorizedImg.onerror = () => {
        entry.btn.textContent = '❌';
        entry.btn.disabled = false;
        resolve();
      };
      colorizedImg.src = `data:image/png;base64,${imageData}`;
    });
  }

  function fallbackEntriesToSingles(entries) {
    setProcessingMode('fallback');
    return Promise.all(entries.map((entry) => {
      entry.btn.disabled = false;
      if (entry.type === 'img') {
        return colorizeImg(entry.target, entry.btn);
      }
      return colorizeCanvas(entry.target, entry.btn);
    })).then(() => {});
  }

  function colorizeChapter(entries) {
    if (!entries.length) return Promise.resolve();
    setProcessingMode('batch');
    chapterModeActive = true;

    const requestId = `chapter-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    return new Promise((resolve) => {
      const cleanup = () => pendingChapterRequests.delete(requestId);
      const timeout = setTimeout(async () => {
        cleanup();
        chapterModeActive = false;
        await fallbackEntriesToSingles(entries);
        resolve();
      }, 120000);

      pendingChapterRequests.set(requestId, {
        entriesById: new Map(entries.map((entry) => [entry.id, entry])),
        pendingIds: new Set(entries.map((entry) => entry.id)),
        operations: [],
        async onComplete() {
          clearTimeout(timeout);
          cleanup();
          await Promise.all(this.operations);

          if (this.pendingIds.size > 0) {
            const remainingEntries = [...this.pendingIds]
              .map((id) => this.entriesById.get(id))
              .filter(Boolean);
            chapterModeActive = false;
            await fallbackEntriesToSingles(remainingEntries);
          } else {
            chapterModeActive = false;
            setProcessingMode('batch');
          }

          resolve();
        },
      });

      chrome.runtime.sendMessage(
        {
          action: 'colorizeChapter',
          requestId,
          items: entries.map((entry) => entry.request),
        },
        async (response) => {
          if (chrome.runtime.lastError || !response || response.success === false || response.accepted !== true) {
            clearTimeout(timeout);
            cleanup();
            chapterModeActive = false;
            await fallbackEntriesToSingles(entries);
            resolve();
          }
        }
      );
    });
  }

  function injectButton(el, onClickFn) {
    if (processedEls.has(el)) return;
    const w = el.tagName === 'IMG' ? el.naturalWidth : el.width;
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

    if (autoColorize && currentProcessingMode !== 'single') {
      enqueueColorization(() => onClickFn(btn));
    }
  }

  function processImg(img) {
    if (processedEls.has(img)) return;
    injectButton(img, (btn) => colorizeImg(img, btn));
  }

  function processCanvas(canvas) {
    if (processedEls.has(canvas)) return;
    injectButton(canvas, (btn) => colorizeCanvas(canvas, btn));
  }

  function scanPage() {
    document.querySelectorAll('img').forEach((img) => {
      if (img.complete && img.naturalWidth >= MIN_SIZE) processImg(img);
      else img.addEventListener('load', () => processImg(img), { once: true });
    });
    document.querySelectorAll('canvas').forEach((canvas) => {
      if (canvas.width >= MIN_SIZE && canvas.height >= MIN_SIZE) processCanvas(canvas);
    });
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === 'IMG') {
          node.complete ? processImg(node) : node.addEventListener('load', () => processImg(node), { once: true });
        } else if (node.tagName === 'CANVAS') {
          waitForCanvas(node);
        }
        node.querySelectorAll?.('img').forEach((img) => {
          img.complete ? processImg(img) : img.addEventListener('load', () => processImg(img), { once: true });
        });
        node.querySelectorAll?.('canvas').forEach((canvas) => waitForCanvas(canvas));
      }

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

  function triggerColorizeAll() {
    autoColorize = true;
    chapterModeActive = false;
    setProcessingMode('single');

    const targets = [
      ...[...document.querySelectorAll('img')]
        .filter((img) => img.naturalWidth >= MIN_SIZE && img.naturalHeight >= MIN_SIZE && img.dataset.colorized !== 'true')
        .map((img) => ({ kind: 'img', el: img })),
      ...[...document.querySelectorAll('canvas')]
        .filter((canvas) => canvas.width >= MIN_SIZE && canvas.height >= MIN_SIZE && canvas.dataset.colorized !== 'true')
        .map((canvas) => ({ kind: 'canvas', el: canvas })),
    ].sort((a, b) => {
      const aRect = a.el.getBoundingClientRect();
      const bRect = b.el.getBoundingClientRect();
      const topDiff = aRect.top - bRect.top;

      if (Math.abs(topDiff) > 8) return topDiff;
      return aRect.left - bRect.left;
    });

    (async () => {
      for (const target of targets) {
        const btn = target.el.closest('[data-mc-wrapper]')?.querySelector('[data-mc-btn]') || document.createElement('button');
        if (target.kind === 'img') {
          await colorizeImg(target.el, btn);
        } else {
          await colorizeCanvas(target.el, btn);
        }
      }
    })();

    return targets.length;
  }

  document.addEventListener('mc:colorizeAll', () => triggerColorizeAll());

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'colorizeAll') {
      sendResponse({ count: triggerColorizeAll() });
      return true;
    }

    if (message.action === 'colorizeChapterItem') {
      const pending = pendingChapterRequests.get(message.requestId);
      if (pending) {
        const entry = pending.entriesById.get(message.result.id);
        if (entry) {
          pending.pendingIds.delete(message.result.id);
          if (message.result.success) {
            pending.operations.push(applyChapterSuccess(entry, message.result.image));
          } else {
            setProcessingMode('fallback');
            entry.btn.disabled = false;
            if (entry.type === 'img') {
              pending.operations.push(colorizeImg(entry.target, entry.btn));
            } else {
              pending.operations.push(colorizeCanvas(entry.target, entry.btn));
            }
          }
        }
      }
      return;
    }

    if (message.action === 'colorizeChapterComplete') {
      const pending = pendingChapterRequests.get(message.requestId);
      if (pending) {
        void pending.onComplete();
      }
      return;
    }

    if (message.action === 'getStats') {
      const allImgs = [...document.querySelectorAll('img')].filter((img) => img.naturalWidth >= MIN_SIZE && img.naturalHeight >= MIN_SIZE);
      const allCanvases = [...document.querySelectorAll('canvas')].filter((canvas) => canvas.width >= MIN_SIZE && canvas.height >= MIN_SIZE);
      const total = allImgs.length + allCanvases.length;
      const colorized = [...allImgs, ...allCanvases].filter((el) => el.dataset.colorized === 'true').length;
      sendResponse({ total, colorized, mode: currentProcessingMode });
      return true;
    }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanPage);
  else scanPage();
})();
