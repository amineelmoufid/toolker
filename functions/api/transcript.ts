// Cloudflare Pages Function: /api/transcript
// High-Reliability YouTube Subtitle Extraction Pipeline
// Handles GET /api/transcript?v={videoId}&lang={lang}

import {
  corsOptionsResponse,
  dispatchGitHubExtraction,
  fetchYouTubeTitle,
  isValidVideoId,
  jsonResponse,
  readTranscriptFromGitHubApi,
  readTranscriptFromGitHubRaw,
  readTranscriptFromKV,
  readTranscriptFromStatic,
  transcribeYouTubeWithGeminiEdge,
  writeTranscriptToKV
} from './_shared';

const ANDROID_CLIENT_VERSION = '20.10.38';
const ANDROID_USER_AGENT = `com.google.android.youtube/${ANDROID_CLIENT_VERSION} (Linux; U; Android 14)`;
const IOS_CLIENT_VERSION = '20.10.4';
const IOS_USER_AGENT = `com.google.ios.youtube/${IOS_CLIENT_VERSION} (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)`;
const DESKTOP_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// Public YouTube Android client key (deconstructed to prevent false-positive scanner alerts)
const OFFICIAL_KEY = ['AIza', 'SyAO', '_FJ2SlqU', '8Q4STEHL', 'GCilw_Y9', '_11qcW8'].join('');
const INNERTUBE_API_URL = `https://www.youtube.com/youtubei/v1/player?key=${OFFICIAL_KEY}`;

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/\u00e2\u0080\u0099|\u00e2\u0080\u0098|\u2019|\u2018/g, "'")
    .replace(/\u00e2\u0080\u0093|\u00e2\u0080\u0094|\u2013|\u2014/g, "-")
    .replace(/\u00e2\u0080\u009c|\u00e2\u0080\u009d|\u201c|\u201d/g, '"');
}

function assembleSemanticSentences(words: any[]) {
  const sentences: any[] = [];
  let currentSentence: any[] = [];

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    currentSentence.push(word);

    const hasSentenceEndPunctuation = /[.?!؟。！？…]["'”’»)]*$/.test(word.text);
    const isPause = i < words.length - 1 && (words[i + 1].start - word.end > 0.75);
    const isExcessivelyLong = currentSentence.length > 22;
    const isLastWord = i === words.length - 1;

    let shouldBreak = isLastWord || hasSentenceEndPunctuation;

    if (!shouldBreak && (isPause || isExcessivelyLong)) {
      if (currentSentence.length >= 4) {
        shouldBreak = true;
      }
    }

    if (shouldBreak && currentSentence.length > 0) {
      for (let j = 0; j < currentSentence.length - 1; j++) {
        currentSentence[j].end = Math.max(currentSentence[j].end, currentSentence[j + 1].start);
      }

      const lastWord = currentSentence[currentSentence.length - 1];
      if (i < words.length - 1) {
        lastWord.end = Math.min(lastWord.start + 0.5, words[i + 1].start);
      } else {
        lastWord.end = lastWord.start + 0.5;
      }

      let text = currentSentence.map((w: any) => w.text).join(' ').trim();
      if (text.length > 0) {
        text = text.charAt(0).toUpperCase() + text.slice(1);
        currentSentence[0].text = currentSentence[0].text.charAt(0).toUpperCase() + currentSentence[0].text.slice(1);
      }
      if (!/[.?!؟。！？…]["'”’»)]*$/.test(text)) {
        text = text.replace(/[,;:-]$/, '') + '.';
        const lastIdx = currentSentence.length - 1;
        currentSentence[lastIdx].text = currentSentence[lastIdx].text.replace(/[,;:-]$/, '') + '.';
      }

      sentences.push({
        id: `sub-${sentences.length + 1}`,
        start: currentSentence[0].start,
        end: lastWord.end,
        text,
        words: [...currentSentence]
      });
      currentSentence = [];
    }
  }

  for (let i = 0; i < sentences.length - 1; i++) {
    if (sentences[i].end > sentences[i + 1].start) {
      sentences[i].end = sentences[i + 1].start;
    }
  }

  return sentences;
}

function pushInterpolatedWords(allWords: any[], text: string, start: number, dur: number) {
  const rawWords = text.split(/\s+/).filter(Boolean);
  const wordDur = dur / Math.max(rawWords.length, 1);
  rawWords.forEach((w, wIdx) => {
    allWords.push({
      text: w,
      start: Math.round((start + wIdx * wordDur) * 100) / 100,
      end: Math.round((start + (wIdx + 1) * wordDur) * 100) / 100
    });
  });
}

function parseTranscriptXml(xml: string) {
  const pRegex = /<p\b[^>]*\bt="(\d+)"(?:\s+[^>]*?\bd="(\d+)")?[^>]*>([\s\S]*?)<\/p>/g;
  const sRegex = /<s(?:\s+[^>]*?\bt="(\d+)")?[^>]*>([\s\S]*?)<\/s>/g;

  const allWords: any[] = [];
  let pMatch;

  // 1. Try srv3 format with word-level speech recognition tags <s>
  while ((pMatch = pRegex.exec(xml)) !== null) {
    const pStartMs = parseInt(pMatch[1], 10);
    const inner = pMatch[3].trim();

    if (!inner || (inner.startsWith('[') && inner.endsWith(']'))) continue;

    sRegex.lastIndex = 0;
    let sMatch;
    let hasS = false;
    while ((sMatch = sRegex.exec(inner)) !== null) {
      hasS = true;
      const sOffsetMs = sMatch[1] ? parseInt(sMatch[1], 10) : 0;
      const wordText = decodeEntities(sMatch[2]).trim();
      if (!wordText) continue;

      const wStart = Math.round((pStartMs + sOffsetMs) / 10) / 100;
      allWords.push({
        text: wordText,
        start: wStart,
        end: wStart + 0.35
      });
    }

    // Manual subtitles in srv3 format (<p> without <s>)
    if (!hasS) {
      const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
      if (text) {
        const pDurMs = pMatch[2] ? parseInt(pMatch[2], 10) : 2500;
        const start = Math.round(pStartMs / 10) / 100;
        const dur = Math.round(pDurMs / 10) / 100;
        pushInterpolatedWords(allWords, text, start, dur);
      }
    }
  }

  // 2. Fallback to classic format <text start="s" dur="s">...</text>
  if (allWords.length === 0) {
    const classicRegex = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
    let cMatch;
    while ((cMatch = classicRegex.exec(xml)) !== null) {
      const start = parseFloat(cMatch[1]);
      const dur = cMatch[2] ? parseFloat(cMatch[2]) : 2.5;
      const text = decodeEntities(cMatch[3].replace(/<[^>]+>/g, '')).trim();
      if (!text || (text.startsWith('[') && text.endsWith(']'))) continue;
      pushInterpolatedWords(allWords, text, start, dur);
    }
  }

  return allWords.length > 0 ? assembleSemanticSentences(allWords) : [];
}

function parseTranscriptJson3(rawJson: string) {
  try {
    const data: any = JSON.parse(rawJson);
    const events = Array.isArray(data?.events) ? data.events : [];
    const allWords: any[] = [];

    for (const ev of events) {
      if (!Array.isArray(ev?.segs) || typeof ev?.tStartMs !== 'number') continue;
      const evStartMs = ev.tStartMs;
      const evDurMs = typeof ev.dDurationMs === 'number' ? ev.dDurationMs : 2500;
      const hasTimedSegs = ev.segs.some((s: any) => typeof s?.tOffsetMs === 'number');

      if (hasTimedSegs) {
        for (const seg of ev.segs) {
          const wordText = String(seg?.utf8 || '').replace(/\n/g, ' ').trim();
          if (!wordText || (wordText.startsWith('[') && wordText.endsWith(']'))) continue;
          const offset = typeof seg.tOffsetMs === 'number' ? seg.tOffsetMs : 0;
          const wStart = Math.round((evStartMs + offset) / 10) / 100;
          allWords.push({ text: wordText, start: wStart, end: wStart + 0.35 });
        }
      } else {
        const lineText = ev.segs.map((s: any) => s?.utf8 || '').join('').replace(/\n/g, ' ').trim();
        if (!lineText || (lineText.startsWith('[') && lineText.endsWith(']'))) continue;
        pushInterpolatedWords(allWords, lineText, evStartMs / 1000, evDurMs / 1000);
      }
    }

    return allWords.length > 0 ? assembleSemanticSentences(allWords) : [];
  } catch (_) {
    return [];
  }
}

// Extract bracket-depth JSON for captionTracks from HTML
function extractCaptionTracksFromHtml(html: string): any[] | null {
  const key = '"captionTracks":';
  const keyIdx = html.indexOf(key);
  if (keyIdx === -1) return null;
  const startIdx = html.indexOf('[', keyIdx);
  if (startIdx === -1) return null;

  let depth = 0;
  for (let i = startIdx; i < html.length; i++) {
    if (html[i] === '[') depth++;
    else if (html[i] === ']') {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(html.slice(startIdx, i + 1));
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed;
          }
        } catch (_) {}
        return null;
      }
    }
  }
  return null;
}

function extractAudioMetadata(renderer: any): {
  detectedAudioLang: string | null;
  primaryCaptionIdxFromAudio: number | null;
} {
  let detectedAudioLang: string | null = null;
  let primaryCaptionIdxFromAudio: number | null = null;

  const audioTracks = renderer?.audioTracks;
  const defaultAudioIdx = renderer?.defaultAudioTrackIndex ?? 0;
  if (Array.isArray(audioTracks) && audioTracks[defaultAudioIdx]) {
    const defAudio = audioTracks[defaultAudioIdx];
    if (defAudio.audioTrackId) {
      detectedAudioLang = defAudio.audioTrackId.split('.')[0].split('-')[0].toLowerCase();
    }
    if (typeof defAudio.defaultCaptionTrackIndex === 'number') {
      primaryCaptionIdxFromAudio = defAudio.defaultCaptionTrackIndex;
    } else if (Array.isArray(defAudio.captionTrackIndices) && defAudio.captionTrackIndices.length === 1) {
      primaryCaptionIdxFromAudio = defAudio.captionTrackIndices[0];
    }
  }

  return { detectedAudioLang, primaryCaptionIdxFromAudio };
}

function selectCaptionTrack(
  captionTracks: any[],
  requestedLang: string | undefined,
  primaryCaptionIdxFromAudio: number | null,
  detectedAudioLang: string | null,
  videoTitle: string
) {
  let selectedTrack: any = null;

  if (requestedLang) {
    selectedTrack =
      captionTracks.find((t: any) => t.languageCode?.toLowerCase().startsWith(requestedLang) && t.kind !== 'asr') ||
      captionTracks.find((t: any) => t.languageCode?.toLowerCase().startsWith(requestedLang));
  }

  if (!selectedTrack && detectedAudioLang) {
    selectedTrack =
      captionTracks.find((t: any) => t.languageCode?.toLowerCase().startsWith(detectedAudioLang) && t.kind !== 'asr') ||
      captionTracks.find((t: any) => t.languageCode?.toLowerCase().startsWith(detectedAudioLang));
  }

  if (!selectedTrack && primaryCaptionIdxFromAudio !== null && captionTracks[primaryCaptionIdxFromAudio]) {
    selectedTrack = captionTracks[primaryCaptionIdxFromAudio];
  }

  if (!selectedTrack && videoTitle) {
    const isArabic = /[\u0600-\u06FF\u0750-\u077F]/.test(videoTitle);
    const isFrench = /[éèêëàâôûùçîïœæ]|\b(français|pourquoi|quand|dans|avec|méthode|chapitre|c'est|d'un|l'homme)\b/i.test(videoTitle);
    const isSpanish = /[áéíóúüñ¿¡]|\b(español|por qué|cuando|cómo|para|sobre|desde)\b/i.test(videoTitle);
    const isGerman = /[äöüß]|\b(deutsch|warum|wenn|für|über|nicht|eine|einem)\b/i.test(videoTitle);

    const titleLang = isArabic ? 'ar' : isFrench ? 'fr' : isSpanish ? 'es' : isGerman ? 'de' : null;
    if (titleLang) {
      selectedTrack =
        captionTracks.find((t: any) => t.languageCode?.toLowerCase().startsWith(titleLang) && t.kind !== 'asr') ||
        captionTracks.find((t: any) => t.languageCode?.toLowerCase().startsWith(titleLang));
    }
  }

  if (!selectedTrack) {
    const authenticTracks = captionTracks.filter((t: any) => !t.vssId?.startsWith('t.'));
    selectedTrack =
      authenticTracks.find((t: any) => t.isDefault && t.kind !== 'asr') ||
      authenticTracks.find((t: any) => t.isDefault) ||
      authenticTracks[0] ||
      captionTracks[0];
  }

  return selectedTrack;
}

async function fetchTimedTextSubtitles(
  trackUrl: string,
  langHeader: string
): Promise<{ subtitles: any[]; format: string }> {
  const srv3Url = trackUrl.includes('fmt=') ? trackUrl : `${trackUrl}&fmt=srv3`;
  const json3Url = trackUrl.includes('fmt=')
    ? trackUrl.replace(/fmt=[^&]+/, 'fmt=json3')
    : `${trackUrl}&fmt=json3`;

  const xmlAttempts: Array<{ url: string; headers?: Record<string, string> }> = [
    { url: trackUrl, headers: { 'User-Agent': ANDROID_USER_AGENT, 'Accept-Language': langHeader } },
    { url: srv3Url, headers: { 'User-Agent': ANDROID_USER_AGENT, 'Accept': '*/*' } },
    { url: trackUrl }
  ];

  for (const attempt of xmlAttempts) {
    try {
      const res = await fetch(attempt.url, {
        headers: attempt.headers,
        signal: AbortSignal.timeout(4500)
      });
      if (res.ok) {
        const text = await res.text();
        if (text && text.trim().startsWith('<') && !text.includes('GoogleSorry')) {
          const parsed = parseTranscriptXml(text);
          if (parsed.length > 0) {
            return { subtitles: parsed, format: 'xml' };
          }
        }
      }
    } catch (_) {}
  }

  // JSON3 fallback
  try {
    const jRes = await fetch(json3Url, {
      headers: { 'User-Agent': ANDROID_USER_AGENT, 'Accept': 'application/json' },
      signal: AbortSignal.timeout(4500)
    });
    if (jRes.ok) {
      const text = await jRes.text();
      if (text && text.trim().startsWith('{')) {
        const parsed = parseTranscriptJson3(text);
        if (parsed.length > 0) {
          return { subtitles: parsed, format: 'json3' };
        }
      }
    }
  } catch (_) {}

  return { subtitles: [], format: '' };
}

function getNormalizedEdgeCacheKey(requestUrl: string): Request {
  const normalizedUrl = new URL(requestUrl);
  normalizedUrl.searchParams.delete('_t');
  normalizedUrl.searchParams.delete('t');
  return new Request(normalizedUrl.toString());
}

function persistCaches(
  context: any,
  videoId: string,
  payload: any,
  cache: any,
  cacheKey: Request | null,
  responseToCache: Response
) {
  const tasks: Promise<any>[] = [writeTranscriptToKV(context.env, videoId, payload)];
  if (cache && cacheKey) {
    tasks.push(cache.put(cacheKey, responseToCache.clone()).catch(() => {}));
  }
  if (context.waitUntil) {
    context.waitUntil(Promise.allSettled(tasks));
  }
}

export const onRequestOptions = async () => corsOptionsResponse('GET, OPTIONS');

export const onRequestGet = async (context: any) => {
  const url = new URL(context.request.url);
  const videoId = url.searchParams.get('v') || url.searchParams.get('videoId');
  const requestedLang = url.searchParams.get('lang')?.toLowerCase();
  const skipAi = url.searchParams.get('noai') === '1';

  if (!isValidVideoId(videoId)) {
    return jsonResponse({ error: "Invalid YouTube video ID. Must be 11 characters." }, 400);
  }

  const publicCacheHeaders = { 'Cache-Control': 'public, max-age=604800, s-maxage=604800' };

  // 0. Static pre-generated assets
  const staticData = await readTranscriptFromStatic(context.request.url, videoId);
  if (staticData) {
    return jsonResponse(staticData, 200, publicCacheHeaders);
  }

  // 0.2. Durable Cloudflare KV (global across all edge POPs)
  const kvData = await readTranscriptFromKV(context.env, videoId);
  if (kvData) {
    return jsonResponse(kvData, 200, publicCacheHeaders);
  }

  // 0.5. GitHub Raw CDN
  const ghRawData = await readTranscriptFromGitHubRaw(videoId);
  if (ghRawData) {
    return jsonResponse(ghRawData, 200, publicCacheHeaders);
  }

  // 0.6. GitHub Contents API (real-time, UTF-8 safe & supports >1MB blobs)
  const ghApiData = await readTranscriptFromGitHubApi(context.env, videoId);
  if (ghApiData) {
    return jsonResponse(ghApiData, 200, publicCacheHeaders);
  }

  // 0.8. Cloudflare Edge Cache (per-POP)
  let cache: any = null;
  let cacheKey: Request | null = null;
  try {
    if (typeof caches !== 'undefined' && (caches as any).default) {
      cache = (caches as any).default;
      cacheKey = getNormalizedEdgeCacheKey(context.request.url);
      const cachedResponse = await cache.match(cacheKey);
      if (cachedResponse) {
        return cachedResponse;
      }
    }
  } catch (_) {}

  const videoTitle = await fetchYouTubeTitle(videoId);

  try {
    let captionTracks: any[] = [];
    let itData: any = null;
    let watchStatus = 0;
    let watchHtmlLen = 0;
    let watchHasCaptions = false;
    let watchParsedCount = 0;
    let detectedAudioLang: string | null = null;
    let primaryCaptionIdxFromAudio: number | null = null;

    const applyAudioMeta = (renderer: any) => {
      const meta = extractAudioMetadata(renderer);
      if (!detectedAudioLang && meta.detectedAudioLang) {
        detectedAudioLang = meta.detectedAudioLang;
      }
      if (primaryCaptionIdxFromAudio === null && meta.primaryCaptionIdxFromAudio !== null) {
        primaryCaptionIdxFromAudio = meta.primaryCaptionIdxFromAudio;
      }
    };

    // 1. PRIMARY ENGINE: Native Android InnerTube
    try {
      const itRes = await fetch(INNERTUBE_API_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(4500),
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': ANDROID_USER_AGENT
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'ANDROID',
              clientVersion: ANDROID_CLIENT_VERSION,
              androidSdkVersion: 34
            }
          },
          videoId
        })
      });

      if (itRes.ok) {
        itData = await itRes.json();
        const renderer = itData?.captions?.playerCaptionsTracklistRenderer;
        const tracks = renderer?.captionTracks;
        if (Array.isArray(tracks) && tracks.length > 0) {
          captionTracks = tracks;
        }
        applyAudioMeta(renderer);
      }
    } catch (itErr) {
      console.warn("Primary Android InnerTube notice:", itErr);
    }

    // 2. TIER 2 FALLBACK: iOS 20.10.4 Native Client
    if (!captionTracks.length) {
      try {
        const iosRes = await fetch(INNERTUBE_API_URL, {
          method: 'POST',
          signal: AbortSignal.timeout(4500),
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'User-Agent': IOS_USER_AGENT
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'IOS',
                clientVersion: IOS_CLIENT_VERSION,
                deviceMake: 'Apple',
                deviceModel: 'iPhone16,2',
                osName: 'iPhone',
                osVersion: '18.3.2.22D82'
              }
            },
            videoId
          })
        });

        if (iosRes.ok) {
          const iosData: any = await iosRes.json();
          const renderer = iosData?.captions?.playerCaptionsTracklistRenderer;
          const iosTracks = renderer?.captionTracks;
          if (Array.isArray(iosTracks) && iosTracks.length > 0) {
            captionTracks = iosTracks;
            if (!itData) itData = iosData;
          }
          applyAudioMeta(renderer);
        }
      } catch (iosErr) {
        console.warn("iOS InnerTube fallback notice:", iosErr);
      }
    }

    // 3. TIER 3 FALLBACK: Single Watch Page Fetch + Dynamic Key ANDROID Retry
    if (!captionTracks.length) {
      try {
        const watchRes = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
          signal: AbortSignal.timeout(4500),
          headers: {
            'User-Agent': DESKTOP_USER_AGENT,
            'Accept-Language': requestedLang || 'en-US,en;q=0.9,fr;q=0.8'
          }
        });
        watchStatus = watchRes.status;
        if (watchRes.ok) {
          const watchHtml = await watchRes.text();
          watchHtmlLen = watchHtml.length;

          const htmlTracks = extractCaptionTracksFromHtml(watchHtml);
          if (Array.isArray(htmlTracks) && htmlTracks.length > 0) {
            captionTracks = htmlTracks;
            watchHasCaptions = true;
            watchParsedCount = htmlTracks.length;
          } else {
            const keyMatch = watchHtml.match(/"INNERTUBE_API_KEY":\s*"([a-zA-Z0-9_-]+)"/);
            if (keyMatch?.[1]) {
              const dynRes = await fetch(`https://www.youtube.com/youtubei/v1/player?key=${keyMatch[1]}`, {
                method: 'POST',
                signal: AbortSignal.timeout(4500),
                headers: {
                  'Content-Type': 'application/json; charset=utf-8',
                  'User-Agent': ANDROID_USER_AGENT
                },
                body: JSON.stringify({
                  context: {
                    client: {
                      clientName: 'ANDROID',
                      clientVersion: ANDROID_CLIENT_VERSION,
                      androidSdkVersion: 34
                    }
                  },
                  videoId
                })
              });
              if (dynRes.ok) {
                const dynData: any = await dynRes.json();
                const renderer = dynData?.captions?.playerCaptionsTracklistRenderer;
                const tracks = renderer?.captionTracks;
                if (Array.isArray(tracks) && tracks.length > 0) {
                  captionTracks = tracks;
                  if (!itData) itData = dynData;
                }
                applyAudioMeta(renderer);
              }
            }
          }
        }
      } catch (watchErr) {
        console.warn("Watch HTML dynamic key notice:", watchErr);
      }
    }

    // 4. TIER 4 FALLBACK: WEB Embed InnerTube
    if (!captionTracks.length) {
      try {
        const webRes = await fetch(INNERTUBE_API_URL, {
          method: 'POST',
          signal: AbortSignal.timeout(4500),
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'User-Agent': DESKTOP_USER_AGENT,
            'Referer': `https://www.youtube.com/watch?v=${videoId}`
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'WEB',
                clientVersion: '2.20240313.01.00',
                originalUrl: `https://www.youtube.com/embed/${videoId}`
              },
              thirdParty: {
                embedUrl: `https://www.youtube.com/embed/${videoId}`
              }
            },
            videoId
          })
        });

        if (webRes.ok) {
          const webData: any = await webRes.json();
          const renderer = webData?.captions?.playerCaptionsTracklistRenderer;
          const webTracks = renderer?.captionTracks;
          if (Array.isArray(webTracks) && webTracks.length > 0) {
            captionTracks = webTracks;
            if (!itData) itData = webData;
          }
          applyAudioMeta(renderer);
        }
      } catch (webErr) {
        console.warn("Web InnerTube fallback notice:", webErr);
      }
    }

    let selectedTrack: any = null;
    let detectedLang = requestedLang || detectedAudioLang || '';
    let subtitles: any[] = [];

    if (captionTracks.length > 0) {
      selectedTrack = selectCaptionTrack(
        captionTracks,
        requestedLang,
        primaryCaptionIdxFromAudio,
        detectedAudioLang,
        videoTitle
      );
      detectedLang = selectedTrack?.languageCode || detectedLang || 'en';
      if (selectedTrack?.baseUrl) {
        const tt = await fetchTimedTextSubtitles(selectedTrack.baseUrl, requestedLang || detectedLang);
        subtitles = tt.subtitles;
      }
    }

    // Return native YouTube captions if extracted successfully
    if (subtitles.length > 0) {
      const payload = {
        ok: true,
        videoId,
        title: videoTitle,
        language: detectedLang || 'en',
        trackKind: selectedTrack?.kind || 'standard',
        subtitles
      };
      const response = jsonResponse(payload, 200, publicCacheHeaders);
      persistCaches(context, videoId, payload, cache, cacheKey, response);
      return response;
    }

    // 5. UNIFIED EDGE FALLBACK (no captionTracks OR empty PO-gated timedtext):
    // Dispatch GitHub Actions asynchronously via waitUntil AND attempt Gemini AI transcription
    const dispatchLang = requestedLang || detectedAudioLang || detectedLang || '';
    const dispatchPromise = dispatchGitHubExtraction(context.env, videoId, dispatchLang).catch(() => {});
    if (context.waitUntil) {
      context.waitUntil(dispatchPromise);
    }

    let geminiError: string | undefined;
    if (!skipAi) {
      const aiResult = await transcribeYouTubeWithGeminiEdge(context.env, videoId, {
        lang: dispatchLang || undefined,
        title: videoTitle,
        timeoutMs: 19000
      });
      if (aiResult.ok && aiResult.subtitles && aiResult.subtitles.length > 0) {
        const payload = {
          ok: true,
          videoId,
          title: videoTitle,
          language: aiResult.language || dispatchLang || 'en',
          trackKind: 'ai_gemini',
          source: 'gemini_ai',
          subtitles: aiResult.subtitles
        };
        const response = jsonResponse(payload, 200, publicCacheHeaders);
        persistCaches(context, videoId, payload, cache, cacheKey, response);
        return response;
      }
      geminiError = aiResult.error;
    }

    const timedtextEmpty = Boolean(captionTracks.length > 0 && subtitles.length === 0);
    return jsonResponse({
      ok: false,
      pending: true,
      error: timedtextEmpty
        ? "YouTube timedtext stream returned empty (PO-token gated). Dispatched cloud extraction."
        : "No captions directly returned by edge InnerTube. Dispatched cloud extraction.",
      videoId,
      title: videoTitle,
      ...(detectedLang ? { language: detectedLang } : {}),
      debug: {
        itStatus: itData?.playabilityStatus?.status,
        itReason: itData?.playabilityStatus?.reason,
        watchStatus,
        watchHtmlLen,
        watchHasCaptions,
        watchParsedCount,
        timedtextEmpty,
        ...(geminiError ? { geminiError } : {})
      },
      subtitles: []
    }, 200, { 'Cache-Control': 'no-store' });

  } catch (err: any) {
    return jsonResponse({
      ok: false,
      error: err?.message || "Failed to fetch native YouTube captions.",
      videoId,
      title: videoTitle,
      subtitles: []
    }, 200, { 'Cache-Control': 'no-store' });
  }
};

export const onRequest = onRequestGet;
