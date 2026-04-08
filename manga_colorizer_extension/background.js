const API_URL = 'http://localhost:8000/colorize';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'colorize') {
    const task = message.imageUrl
      ? handleColorize(message.imageUrl, message.referer)   // <img> — fetch by URL
      : handleColorizeBase64(message.imageData);             // <canvas> — data already in memory
    task
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ success: false, error: err.message }));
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
  // Also grab cookies for the parent domain (e.g. .mangakakalot.gg for cdn.mangakakalot.gg)
  const parts = urlObj.hostname.split('.');
  if (parts.length > 2) {
    const parentDomain = parts.slice(-2).join('.');
    const parentCookies = await chrome.cookies.getAll({ domain: parentDomain });
    cookies.push(...parentCookies);
  }
  // Deduplicate by name
  const seen = new Set();
  const unique = cookies.filter(c => seen.has(c.name) ? false : seen.add(c.name));
  return unique.map(c => `${c.name}=${c.value}`).join('; ');
}

async function handleColorize(imageUrl, referer) {
  const cookieHeader = await getCookieHeader(imageUrl);
  const headers = {
    'Referer': referer || imageUrl,
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  };
  if (cookieHeader) headers['Cookie'] = cookieHeader;

  const imgResponse = await fetch(imageUrl, { headers });
  if (!imgResponse.ok) throw new Error(`Failed to fetch image: ${imgResponse.status}`);
  const blob = await imgResponse.blob();

  // Build FormData and POST to FastAPI
  const formData = new FormData();
  formData.append('file', blob, 'panel.png');

  const response = await fetch(API_URL, { method: 'POST', body: formData });

  if (!response.ok) {
    throw new Error(`Server error: ${response.status}`);
  }

  // Convert response blob → base64 to send back via message
  const resultBlob = await response.blob();
  const base64Result = await blobToBase64(resultBlob);
  return { success: true, imageData: base64Result };
}

async function handleColorizeBase64(base64ImageData) {
  const binaryString = atob(base64ImageData);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'image/png' });

  const formData = new FormData();
  formData.append('file', blob, 'panel.png');

  const response = await fetch(API_URL, { method: 'POST', body: formData });
  if (!response.ok) throw new Error(`Server error: ${response.status}`);

  const resultBlob = await response.blob();
  return { success: true, imageData: await blobToBase64(resultBlob) };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result); // full data URL: "data:image/png;base64,..."
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
