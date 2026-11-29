// Toolker Subtitle Companion - Content Script
// Bridges Toolker web application with the browser extension for 100% residential subtitle extraction

const EXTENSION_VERSION = '1.0.6';

function announceReady() {
  window.postMessage({
    type: 'TOOLKER_EXTENSION_READY',
    version: EXTENSION_VERSION,
    capabilities: [
      'direct_youtube_extraction',
      'residential_ip',
      'smart_title_detection',
      'android_spoofing',
      'ios_fallback',
      'audio_track_language_detection'
    ]
  }, '*');
}

announceReady();
setInterval(announceReady, 2000);

window.addEventListener('message', (event) => {
  if (event.source !== window) return;

  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'TOOLKER_EXTENSION_PING') {
    announceReady();
    return;
  }

  if (data.type === 'TOOLKER_REQ_SUBTITLES') {
    const { videoId, requestId, lang, title } = data;
    console.log('[Toolker Companion] Content script received extraction request for:', videoId, title);

    if (!chrome?.runtime?.id) {
      window.postMessage({
        type: 'TOOLKER_RES_SUBTITLES',
        requestId,
        ok: false,
        error: 'Extension updated/reloaded — refresh page once.'
      }, '*');
      return;
    }

    try {
      chrome.runtime.sendMessage(
        { type: 'TOOLKER_FETCH_SUBTITLES', videoId, lang, title },
        (response) => {
          const lastErr = chrome.runtime.lastError;
          if (lastErr) {
            console.warn('[Toolker Companion] Runtime message error:', lastErr);
          }
          window.postMessage({
            type: 'TOOLKER_RES_SUBTITLES',
            requestId,
            ...(response || {
              ok: false,
              error: lastErr?.message?.includes('context invalidated')
                ? 'Extension updated/reloaded — refresh page once.'
                : (lastErr?.message || 'Extension failed to respond')
            })
          }, '*');
        }
      );
    } catch (err) {
      console.warn('[Toolker Companion] Context error while sending message:', err);
      window.postMessage({
        type: 'TOOLKER_RES_SUBTITLES',
        requestId,
        ok: false,
        error: 'Extension updated/reloaded — refresh page once.'
      }, '*');
    }
  }
});
