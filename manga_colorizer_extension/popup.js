const dot = document.getElementById('statusDot');
const totalEl = document.getElementById('total');
const colorizedEl = document.getElementById('colorized');
const progressFillEl = document.getElementById('progressFill');
const progressPercentEl = document.getElementById('progressPercent');
const progressSummaryEl = document.getElementById('progressSummary');
const progressCaptionEl = document.getElementById('progressCaption');
const remainingLabelEl = document.getElementById('remainingLabel');
const modeBadgeEl = document.getElementById('modeBadge');
const statusPulseEl = document.getElementById('statusPulse');
const btn = document.getElementById('colorizeAll');
const msg = document.getElementById('message');

let activeTabId = null;
let statsPoll = null;

function updateProgress(total, colorized) {
  const safeTotal = Number.isFinite(total) ? total : 0;
  const safeColorized = Number.isFinite(colorized) ? colorized : 0;
  const boundedColorized = Math.min(Math.max(safeColorized, 0), Math.max(safeTotal, 0));
  const percent = safeTotal > 0 ? Math.round((boundedColorized / safeTotal) * 100) : 0;
  const remaining = Math.max(safeTotal - boundedColorized, 0);

  totalEl.textContent = safeTotal;
  colorizedEl.textContent = boundedColorized;
  progressFillEl.style.width = `${percent}%`;
  progressPercentEl.textContent = `${percent}%`;
  progressSummaryEl.textContent = `${boundedColorized} of ${safeTotal} images done`;
  remainingLabelEl.textContent = `${remaining} remaining`;

  if (safeTotal === 0) {
    progressCaptionEl.textContent = 'No manga panels detected yet';
  } else if (boundedColorized >= safeTotal) {
    progressCaptionEl.textContent = 'Every detected panel is colorized';
  } else if (boundedColorized > 0) {
    progressCaptionEl.textContent = 'Colorization is in progress';
  } else {
    progressCaptionEl.textContent = 'Ready to colorize this page';
  }
}

function setMessage(text, { pulse = false } = {}) {
  msg.textContent = text;
  statusPulseEl.classList.toggle('visible', pulse);
}

function updateModeBadge(mode) {
  const normalizedMode = mode || 'idle';
  const modeConfig = {
    idle: { label: 'Waiting', className: 'idle' },
    batch: { label: 'Batched', className: 'batch' },
    single: { label: 'Single', className: 'single' },
    fallback: { label: 'Batch Fallback', className: 'fallback' },
  };
  const config = modeConfig[normalizedMode] || modeConfig.idle;
  modeBadgeEl.className = `mode-badge ${config.className}`;
  modeBadgeEl.textContent = config.label;
}

function fetchStats() {
  if (!activeTabId) return;

  chrome.tabs.sendMessage(activeTabId, { action: 'getStats' }, (response) => {
    if (chrome.runtime.lastError || !response) {
      return;
    }

    updateProgress(response.total, response.colorized);
    updateModeBadge(response.mode);

    if (response.total > 0 && response.colorized >= response.total) {
      setMessage('All images colorized!');
      btn.disabled = false;
    }
  });
}

function startStatsPolling() {
  if (statsPoll) clearInterval(statsPoll);
  statsPoll = setInterval(fetchStats, 1000);
}

chrome.runtime.sendMessage({ action: 'checkServer' }, (response) => {
  if (chrome.runtime.lastError || !response) {
    dot.className = 'status-dot offline';
    setMessage('Server offline - start FastAPI server first.');
    return;
  }

  if (response.online) {
    dot.className = 'status-dot online';
    setMessage('Server ready.');
    updateModeBadge('idle');
    btn.disabled = false;
  } else {
    dot.className = 'status-dot offline';
    setMessage('Server not ready (model loading?).', { pulse: true });
  }
});

chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab) return;

  activeTabId = tab.id;
  fetchStats();
  startStatsPolling();
});

btn.addEventListener('click', () => {
  btn.disabled = true;
  setMessage('Colorizing page...', { pulse: true });

  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab) {
      setMessage('No active tab found.');
      btn.disabled = false;
      return;
    }

    activeTabId = tab.id;

    chrome.scripting.executeScript(
      {
        target: { tabId: tab.id, allFrames: true },
        func: () => document.dispatchEvent(new CustomEvent('mc:colorizeAll')),
      },
      () => {
        if (chrome.runtime.lastError) {
          setMessage('Could not inject into page: ' + chrome.runtime.lastError.message);
          btn.disabled = false;
        } else {
          setMessage('Colorizing panels one by one...', { pulse: true });
          updateModeBadge('batch');
          fetchStats();
        }
      }
    );
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'imageColorized') {
    fetchStats();
  }
});

window.addEventListener('unload', () => {
  if (statsPoll) clearInterval(statsPoll);
});
