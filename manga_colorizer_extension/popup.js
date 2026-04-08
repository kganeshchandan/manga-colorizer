const dot = document.getElementById('statusDot');
const totalEl = document.getElementById('total');
const colorizedEl = document.getElementById('colorized');
const btn = document.getElementById('colorizeAll');
const msg = document.getElementById('message');

// Check server health
chrome.runtime.sendMessage({ action: 'checkServer' }, (response) => {
  if (chrome.runtime.lastError || !response) {
    dot.className = 'status-dot offline';
    msg.textContent = 'Server offline — start FastAPI server first.';
    return;
  }
  if (response.online) {
    dot.className = 'status-dot online';
    msg.textContent = 'Server ready.';
    btn.disabled = false;
  } else {
    dot.className = 'status-dot offline';
    msg.textContent = 'Server not ready (model loading?).';
  }
});

// Get page stats from content script
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab) return;
  chrome.tabs.sendMessage(tab.id, { action: 'getStats' }, (response) => {
    if (chrome.runtime.lastError || !response) return;
    totalEl.textContent = response.total;
    colorizedEl.textContent = response.colorized;
  });
});

// Colorize All button — uses executeScript to dispatch a DOM event into all frames,
// bypassing chrome.tabs.sendMessage which can fail on SPAs / cross-frame pages.
btn.addEventListener('click', () => {
  btn.disabled = true;
  msg.textContent = 'Colorizing... (this may take a while)';

  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab) { msg.textContent = 'No active tab found.'; btn.disabled = false; return; }

    chrome.scripting.executeScript(
      {
        target: { tabId: tab.id, allFrames: true },
        func: () => document.dispatchEvent(new CustomEvent('mc:colorizeAll')),
      },
      () => {
        if (chrome.runtime.lastError) {
          msg.textContent = 'Could not inject into page: ' + chrome.runtime.lastError.message;
          btn.disabled = false;
        } else {
          msg.textContent = 'Colorizing panels one by one...';
        }
      }
    );
  });
});

// Listen for colorized updates from content script
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'imageColorized') {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (!tab) return;
      chrome.tabs.sendMessage(tab.id, { action: 'getStats' }, (response) => {
        if (chrome.runtime.lastError || !response) return;
        colorizedEl.textContent = response.colorized;
        totalEl.textContent = response.total;
        if (response.colorized >= response.total && response.total > 0) {
          msg.textContent = 'All images colorized!';
          btn.disabled = false;
        }
      });
    });
  }
});
