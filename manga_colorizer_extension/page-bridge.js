// Runs in MAIN world (same JS context as the page).
// Bridges blob: URL fetches between the isolated content script and the page context.

window.addEventListener('mc:fetchBlob', async (e) => {
  const { url, reqId } = e.detail;
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    window.dispatchEvent(new CustomEvent('mc:blobData', { detail: { reqId, base64 } }));
  } catch (err) {
    window.dispatchEvent(new CustomEvent('mc:blobData', { detail: { reqId, error: err.message } }));
  }
});
