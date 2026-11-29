// Toolker Subtitle Companion - Background Service Worker
// Extracts authentic YouTube subtitle XML directly using the user's residential browser session

const EXTENSION_VERSION = '1.0.6';
const OFFICIAL_KEY = ['AIza', 'SyAO', '_FJ2SlqU', '8Q4STEHL', 'GCilw_Y9', '_11qcW8'].join('');

const CLIENT_CONFIGS = {
  ANDROID: {
    buildUrl: (key) => `https://www.youtube.com/youtubei/v1/player?key=${key}`,
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 34
    }
  },
  IOS: {
    buildUrl: (key) => `https://www.youtube.com/youtubei/v1/player?alt=json&key=${key}`,
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82'
    }
  }
};

const TITLE_LANGUAGE_RULES = [
  {
    lang: 'fr',
    pattern: /[éèêëàâôûùçîïœæ]|\b(french|français|francais|pourquoi|dans|avec|methode|méthode|chapitre)\b/i
  },
  {
    lang: 'es',
    pattern: /[áéíóúüñ¿¡]|\b(spanish|español|espanol|por qué|como|cuando|capitulo|capítulo)\b/i
  },
  {
    lang: 'de',
    pattern: /[äöüß]|\b(german|deutsch|warum|wie|kapitel)\b/i
  },
  {
    lang: 'pt',
    pattern: /[ãõç]|\b(portuguese|português|portugues|capitulo|capítulo)\b/i
  },
  {
    lang: 'it',
    pattern: /\b(italian|italiano|perché|capitolo)\b/i
  },
  {
    lang: 'ar',
    pattern: /[\u0600-\u06FF\u0750-\u077F]/
  },
  {
    lang: 'ja',
    pattern: /[\u3040-\u309F\u30A0-\u30FF]/
  },
  {
    lang: 'ko',
    pattern: /[\uAC00-\uD7AF\u1100-\u11FF]/
  },
  {
    lang: 'zh',
    pattern: /[\u4E00-\u9FFF]/
  },
  {
    lang: 'ru',
    pattern: /[\u0400-\u04FF]/
  }
];

/**
 * Configure declarativeNetRequest header rules so MV3 service-worker fetch()
 * strips the `Origin: chrome-extension://...` header (which YouTube rejects
 * with HTTP 403) and applies matching mobile User-Agents per InnerTube client.
 */
async function setupNetRules() {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) {
    return;
  }
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1, 2, 3],
      addRules: [
        {
          id: 1,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Origin', operation: 'remove' },
              {
                header: 'User-Agent',
                operation: 'set',
                value: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)'
              }
            ]
          },
          condition: {
            urlFilter: 'youtubei/v1/player?key=',
            resourceTypes: ['xmlhttprequest', 'other']
          }
        },
        {
          id: 2,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Origin', operation: 'remove' }
            ]
          },
          condition: {
            urlFilter: 'api/timedtext',
            resourceTypes: ['xmlhttprequest', 'other']
          }
        },
        {
          id: 3,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Origin', operation: 'remove' },
              {
                header: 'User-Agent',
                operation: 'set',
                value: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)'
              }
            ]
          },
          condition: {
            urlFilter: 'youtubei/v1/player?alt=json',
            resourceTypes: ['xmlhttprequest', 'other']
          }
        }
      ]
    });
  } catch (err) {
    console.warn('[Toolker Companion] Failed to register declarativeNetRequest rules:', err);
  }
}

let rulesReady = setupNetRules();

chrome.runtime?.onInstalled?.addListener(() => {
  rulesReady = setupNetRules();
});

chrome.runtime?.onStartup?.addListener(() => {
  rulesReady = setupNetRules();
});

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildTimedtextUrl(baseUrl, fmt) {
  const separator = baseUrl.includes('?') ? '&' : '?';
  if (/[?&]fmt=[^&]*/.test(baseUrl)) {
    return baseUrl.replace(/([?&]fmt=)[^&]*/, `$1${fmt}`);
  }
  return `${baseUrl}${separator}fmt=${fmt}`;
}

function isValidSubtitleXml(text) {
  if (!text || text.length < 50) return false;
  const trimmed = text.trim();
  return trimmed.startsWith('<') && (trimmed.includes('<p ') || trimmed.includes('<text '));
}

function convertJson3ToSrv3Xml(jsonText) {
  try {
    const parsed = JSON.parse(jsonText);
    const events = Array.isArray(parsed?.events) ? parsed.events : [];
    const lines = [];

    for (const ev of events) {
      if (!Array.isArray(ev?.segs) || typeof ev.tStartMs !== 'number') continue;
      const startMs = Math.max(0, Math.round(ev.tStartMs));
      const durMs = Math.max(100, Math.round(ev.dDurationMs || 2000));
      const segsXml = ev.segs
        .filter((s) => typeof s?.utf8 === 'string' && s.utf8.trim() !== '')
        .map((s) => {
          const offsetAttr = typeof s.tOffsetMs === 'number' && s.tOffsetMs > 0
            ? ` t="${Math.round(s.tOffsetMs)}"`
            : '';
          return `<s${offsetAttr}>${escapeXml(s.utf8)}</s>`;
        })
        .join('');

      if (segsXml) {
        lines.push(`<p t="${startMs}" d="${durMs}">${segsXml}</p>`);
      }
    }

    if (lines.length === 0) return '';
    return `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body>\n${lines.join('\n')}\n</body></timedtext>`;
  } catch (err) {
    console.warn('[Toolker Companion] json3 parse error:', err);
    return '';
  }
}

async function fetchInnerTubePlayer(videoId, apiKey, clientKey) {
  const cfg = CLIENT_CONFIGS[clientKey];
  if (!cfg) return null;

  try {
    const res = await fetch(cfg.buildUrl(apiKey), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: { client: cfg.client },
        videoId
      })
    });

    if (!res.ok) {
      console.warn(`[Toolker Companion] ${clientKey} InnerTube HTTP ${res.status}`);
      return null;
    }

    const data = await res.json();
    const status = data?.playabilityStatus?.status;
    if (status && status !== 'OK') {
      console.warn(`[Toolker Companion] ${clientKey} playability status:`, status, data?.playabilityStatus?.reason || '');
      return null;
    }

    const renderer = data?.captions?.playerCaptionsTracklistRenderer;
    const tracks = renderer?.captionTracks;
    if (Array.isArray(tracks) && tracks.length > 0) {
      return { data, renderer, tracks };
    }
  } catch (err) {
    console.warn(`[Toolker Companion] ${clientKey} InnerTube notice:`, err);
  }
  return null;
}

async function fetchWatchPageDynamicKey(videoId, requestedLang) {
  try {
    const watchRes = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: {
        'Accept-Language': requestedLang || 'en-US,en;q=0.9,fr;q=0.8'
      }
    });
    if (!watchRes.ok) return null;
    const html = await watchRes.text();
    const keyMatch = html.match(/"INNERTUBE_API_KEY":\s*"([a-zA-Z0-9_-]+)"/);
    return keyMatch?.[1] || null;
  } catch (err) {
    console.warn('[Toolker Companion] Watch page key lookup notice:', err);
    return null;
  }
}

async function extractFromOpenYouTubeTab(videoId) {
  if (!chrome.tabs?.query || !chrome.scripting?.executeScript) {
    return null;
  }
  try {
    const tabs = await chrome.tabs.query({
      url: ['*://www.youtube.com/watch*', '*://m.youtube.com/watch*', '*://www.youtube.com/shorts/*']
    });
    const targetTab = tabs.find((t) => t.id && t.url && t.url.includes(videoId));
    if (!targetTab?.id) return null;

    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      world: 'MAIN',
      func: () => {
        const pr = window.ytInitialPlayerResponse;
        const renderer = pr?.captions?.playerCaptionsTracklistRenderer;
        if (!renderer?.captionTracks?.length) return null;
        return {
          title: pr?.videoDetails?.title || '',
          renderer
        };
      }
    });

    const payload = results?.[0]?.result;
    if (!payload?.renderer?.captionTracks?.length) return null;
    return {
      data: { videoDetails: { title: payload.title } },
      renderer: payload.renderer,
      tracks: payload.renderer.captionTracks
    };
  } catch (err) {
    console.warn('[Toolker Companion] Open YouTube tab fallback notice:', err);
    return null;
  }
}

function pickTrackByLangPrefix(authenticTracks, allTracks, langPrefix) {
  if (!langPrefix) return null;
  const p = langPrefix.toLowerCase().split('-')[0];
  return (
    authenticTracks.find((t) => t.languageCode?.toLowerCase().startsWith(p) && t.kind !== 'asr') ||
    authenticTracks.find((t) => t.languageCode?.toLowerCase().startsWith(p)) ||
    allTracks.find((t) => t.languageCode?.toLowerCase().startsWith(p))
  );
}

function selectCaptionTrack(renderer, requestedLang, resolvedTitle) {
  const captionTracks = renderer?.captionTracks || [];
  const authenticTracks = captionTracks.filter((t) => !t.vssId || !t.vssId.startsWith('t.'));

  // 1. Explicit requested language prefix
  if (requestedLang) {
    const match = pickTrackByLangPrefix(authenticTracks, captionTracks, requestedLang);
    if (match) return match;
  }

  // 2. Default audio track language (handles auto-dubbed multi-audio like 5ncSARB3H3k & multi-caption TEDx like 8S0FDjFBj8o)
  const audioTracks = renderer?.audioTracks;
  if (Array.isArray(audioTracks) && audioTracks.length > 0) {
    const defaultAudioIdx = typeof renderer.defaultAudioTrackIndex === 'number' ? renderer.defaultAudioTrackIndex : 0;
    const defaultAudio = audioTracks[defaultAudioIdx] || audioTracks[0];
    const audioLangPrefix = defaultAudio?.audioTrackId?.split('.')?.[0]?.split('-')?.[0];
    if (audioLangPrefix) {
      const audioLangMatch = pickTrackByLangPrefix(authenticTracks, captionTracks, audioLangPrefix);
      if (audioLangMatch) return audioLangMatch;
    }
    const defCapIdx = defaultAudio?.defaultCaptionTrackIndex;
    if (typeof defCapIdx === 'number' && captionTracks[defCapIdx]) {
      return captionTracks[defCapIdx];
    }
    if (Array.isArray(defaultAudio?.captionTrackIndices) && defaultAudio.captionTrackIndices.length === 1) {
      const onlyIdx = defaultAudio.captionTrackIndices[0];
      if (typeof onlyIdx === 'number' && captionTracks[onlyIdx]) {
        return captionTracks[onlyIdx];
      }
    }
  }

  // 3. Language heuristic from caller title or InnerTube videoDetails.title
  if (resolvedTitle) {
    for (const rule of TITLE_LANGUAGE_RULES) {
      if (rule.pattern.test(resolvedTitle)) {
        const titleMatch = pickTrackByLangPrefix(authenticTracks, captionTracks, rule.lang);
        if (titleMatch) return titleMatch;
      }
    }
  }

  // 4. Fallback hierarchy: authentic non-ASR / default / English / first available
  return (
    authenticTracks.find((t) => t.languageCode?.toLowerCase().startsWith('en') && t.kind !== 'asr') ||
    authenticTracks.find((t) => t.languageCode?.toLowerCase().startsWith('en')) ||
    authenticTracks.find((t) => t.isDefault && t.kind !== 'asr') ||
    authenticTracks.find((t) => t.isDefault) ||
    authenticTracks.find((t) => t.kind !== 'asr') ||
    captionTracks.find((t) => t.languageCode?.toLowerCase().startsWith('en')) ||
    captionTracks[0]
  );
}

async function fetchTimedtextXml(trackUrl) {
  // 1. Try srv3 XML (preserves word-level <s> timestamps)
  try {
    const srv3Res = await fetch(buildTimedtextUrl(trackUrl, 'srv3'));
    if (srv3Res.ok) {
      const srv3Text = await srv3Res.text();
      if (isValidSubtitleXml(srv3Text)) return srv3Text;
    }
  } catch (err) {
    console.warn('[Toolker Companion] srv3 fetch notice:', err);
  }

  // 2. Fallback to raw baseUrl
  try {
    const rawRes = await fetch(trackUrl);
    if (rawRes.ok) {
      const rawText = await rawRes.text();
      if (isValidSubtitleXml(rawText)) return rawText;
    }
  } catch (err) {
    console.warn('[Toolker Companion] raw timedtext fetch notice:', err);
  }

  // 3. Fallback to json3 converted into srv3 XML
  try {
    const json3Res = await fetch(buildTimedtextUrl(trackUrl, 'json3'));
    if (json3Res.ok) {
      const json3Text = await json3Res.text();
      const convertedXml = convertJson3ToSrv3Xml(json3Text);
      if (isValidSubtitleXml(convertedXml)) return convertedXml;
    }
  } catch (err) {
    console.warn('[Toolker Companion] json3 fetch notice:', err);
  }

  return '';
}

async function extractYouTubeSubtitles(videoId, requestedLang, videoTitle = '') {
  await rulesReady;

  // Tier 1: ANDROID InnerTube with Official Key
  let playerResult = await fetchInnerTubePlayer(videoId, OFFICIAL_KEY, 'ANDROID');

  // Tier 2: IOS InnerTube fallback
  if (!playerResult) {
    playerResult = await fetchInnerTubePlayer(videoId, OFFICIAL_KEY, 'IOS');
  }

  // Tier 3: Watch-page dynamic INNERTUBE_API_KEY (IOS then ANDROID) + open YouTube tab DOM check
  if (!playerResult) {
    const dynamicKey = await fetchWatchPageDynamicKey(videoId, requestedLang);
    if (dynamicKey) {
      playerResult =
        (await fetchInnerTubePlayer(videoId, dynamicKey, 'IOS')) ||
        (await fetchInnerTubePlayer(videoId, dynamicKey, 'ANDROID'));
    }
  }

  if (!playerResult) {
    playerResult = await extractFromOpenYouTubeTab(videoId);
  }

  if (!playerResult?.tracks?.length) {
    throw new Error('No caption tracks found on YouTube for this video');
  }

  const resolvedTitle = videoTitle || playerResult.data?.videoDetails?.title || '';
  const selectedTrack = selectCaptionTrack(playerResult.renderer, requestedLang, resolvedTitle);
  if (!selectedTrack?.baseUrl) {
    throw new Error('No downloadable caption track URL available for this video');
  }

  const xmlText = await fetchTimedtextXml(selectedTrack.baseUrl);
  if (!xmlText) {
    throw new Error('Timedtext XML returned empty response');
  }

  return {
    ok: true,
    videoId,
    version: EXTENSION_VERSION,
    lang: selectedTrack.languageCode || 'en',
    trackKind: selectedTrack.kind || 'standard',
    title: playerResult.data?.videoDetails?.title || videoTitle || '',
    xml: xmlText,
    track: selectedTrack
  };
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request?.type === 'TOOLKER_FETCH_SUBTITLES') {
    const { videoId, lang, title = '' } = request;
    if (!videoId || typeof videoId !== 'string' || videoId.length !== 11) {
      sendResponse({ ok: false, error: 'Invalid videoId' });
      return true;
    }

    extractYouTubeSubtitles(videoId, lang, title)
      .then((result) => sendResponse(result))
      .catch((err) => {
        console.error('[Toolker Companion] Extraction error:', err);
        sendResponse({ ok: false, error: err?.message || 'Extraction failed' });
      });

    return true;
  }
});
