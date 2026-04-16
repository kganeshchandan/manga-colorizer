const API_URL = 'http://localhost:8000/colorize';
const API_CHAPTER_URL = 'http://localhost:8000/colorize/chapter';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'colorize') {
    const task = message.imageUrl
      ? handleColorize(message.imageUrl, message.referer)
      : handleColorizeBase64(message.imageData);
    task
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'colorizeChapter') {
    handleColorizeChapter(message.requestId, message.items || [], sender).catch(() => {});
    sendResponse({ success: true, accepted: true });
    return true;
  }

  if (message.action === 'checkServer') {
    fetch('http://localhost:8000/health')
      .then(r => r.json())
      .then(data => sendResponse({ online: data.model_ready === true }))
      .catch(() => sendResponse({ online: false }));
    return true;
  }
});

async function getCookieHeader(url) {
  const urlObj = new URL(url);
  const cookies = await chrome.cookies.getAll({ domain: urlObj.hostname });

  const parts = urlObj.hostname.split('.');
  if (parts.length > 2) {
    const parentDomain = parts.slice(-2).join('.');
    const parentCookies = await chrome.cookies.getAll({ domain: parentDomain });
    cookies.push(...parentCookies);
  }

  const seen = new Set();
  const unique = cookies.filter(c => seen.has(c.name) ? false : seen.add(c.name));
  return unique.map(c => `${c.name}=${c.value}`).join('; ');
}

async function buildFetchHeaders(imageUrl, referer) {
  const cookieHeader = await getCookieHeader(imageUrl);
  const headers = {
    Referer: referer || imageUrl,
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  };
  if (cookieHeader) headers.Cookie = cookieHeader;
  return headers;
}

async function handleColorize(imageUrl, referer) {
  const blob = await fetchSourceBlob({ imageUrl, referer });

  const formData = new FormData();
  formData.append('file', blob, 'panel.png');

  const response = await fetch(API_URL, { method: 'POST', body: formData });
  if (!response.ok) {
    throw new Error(`Server error: ${response.status}`);
  }

  const resultBlob = await response.blob();
  const base64Result = await blobToBase64(resultBlob);
  return { success: true, imageData: base64Result };
}

async function handleColorizeBase64(base64ImageData) {
  const blob = base64ToBlob(base64ImageData);

  const formData = new FormData();
  formData.append('file', blob, 'panel.png');

  const response = await fetch(API_URL, { method: 'POST', body: formData });
  if (!response.ok) throw new Error(`Server error: ${response.status}`);

  const resultBlob = await response.blob();
  return { success: true, imageData: await blobToBase64(resultBlob) };
}

async function handleColorizeChapter(requestId, items, sender) {
  if (!requestId) {
    throw new Error('Missing chapter request id.');
  }

  const target = {
    tabId: sender.tab?.id,
    frameId: sender.frameId,
  };
  if (!target.tabId && target.tabId !== 0) {
    throw new Error('Missing tab context for chapter response.');
  }

  const manifestEntries = [];
  const formData = new FormData();

  for (const item of items) {
    if (item.imageData) {
      const fileName = `${item.id}.png`;
      formData.append('files', base64ToBlob(item.imageData), fileName);
      manifestEntries.push({
        id: item.id,
        source: 'upload',
        upload_key: fileName,
      });
      continue;
    }

    manifestEntries.push({
      id: item.id,
      source: 'url',
      image_url: item.imageUrl,
      headers: await buildFetchHeaders(item.imageUrl, item.referer),
    });
  }

  formData.append('manifest', JSON.stringify({ entries: manifestEntries }));

  const response = await fetch(API_CHAPTER_URL, {
    method: 'POST',
    body: formData,
  });
  if (!response.ok) {
    throw new Error(`Server error: ${response.status}`);
  }

  const payload = await response.json();
  const results = Array.isArray(payload.results) ? payload.results : [];

  for (const result of results) {
    await sendToContent(target, {
      action: 'colorizeChapterItem',
      requestId,
      result,
    });
  }

  await sendToContent(target, {
    action: 'colorizeChapterComplete',
    requestId,
  });
}

function sendToContent(target, payload) {
  return chrome.tabs.sendMessage(target.tabId, payload, { frameId: target.frameId }).catch(() => {});
}

async function fetchSourceBlob(item) {
  const { imageUrl, referer } = item;
  const headers = await buildFetchHeaders(imageUrl, referer);
  const imgResponse = await fetch(imageUrl, { headers });
  if (!imgResponse.ok) throw new Error(`Failed to fetch image: ${imgResponse.status}`);
  return imgResponse.blob();
}

function base64ToBlob(base64ImageData) {
  const binaryString = atob(base64ImageData);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i += 1) bytes[i] = binaryString.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
