import { SubtitleLine } from '../../types';
import { parseTranscriptXml, reconstructSubtitlesSemantically } from './mockClips';

export const MIN_EXTENSION_VERSION = '1.0.6';

export interface SubtitleAttempt {
  step: string;
  ok: boolean;
  detail: string;
}

export interface SubtitleFetchResult {
  subtitles: SubtitleLine[];
  source:
    | 'bookmarklet'
    | 'extension'
    | 'edge'
    | 'local'
    | 'static'
    | 'cache'
    | 'extract'
    | 'gemini'
    | 'none';
  language?: string;
  trackKind?: string;
  title?: string;
  error?: string;
  pending?: boolean;
  attempts: SubtitleAttempt[];
}

export interface FetchSubtitlesOptions {
  videoId: string;
  title?: string;
  lang?: string;
  hasExtension?: boolean;
  extensionVersion?: string | null;
  pollMaxAttempts?: number;
  pollIntervalMs?: number;
  enableLocalDaemon?: boolean;
  enableGeminiFallback?: boolean;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

// Tracks recent POST /api/extract dispatches per videoId to avoid duplicate workflow triggers
const recentlyDispatchedExtract = new Map<string, number>();
const EXTRACT_DEDUP_WINDOW_MS = 120_000;

export function isExtensionVersionSupported(
  version: string | null | undefined,
  minVersion: string = MIN_EXTENSION_VERSION
): boolean {
  if (!version || typeof version !== 'string') return false;
  const pa = version.trim().replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = minVersion.trim().replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return true;
    if (va < vb) return false;
  }
  return true;
}

export function extractYouTubeId(input: string): string | null {
  if (!input) return null;
  const clean = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(clean)) return clean;
  const regExp = /(?:youtu\.be\/|(?:youtube\.com|youtube-nocookie\.com)\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/|live\/))([a-zA-Z0-9_-]{11})/i;
  const match = clean.match(regExp);
  return match ? match[1] : null;
}

export function inferLanguageHint(title?: string): string {
  if (!title) return '';
  const t = title.toLowerCase();
  if (
    /[éèêëàâôûùçîïœæ]/i.test(title) ||
    /\b(français|francais|pourquoi|méthode|chapitre|leçon|bonjour)\b/i.test(t)
  ) {
    return 'fr';
  }
  if (/[áéíóúüñ¿¡]/i.test(title) || /\b(español|espanol|por qué|capítulo)\b/i.test(t)) {
    return 'es';
  }
  if (/[äöüß]/i.test(title) || /\b(deutsch|warum|kapitel)\b/i.test(t)) {
    return 'de';
  }
  if (/[\u0600-\u06FF\u0750-\u077F]/.test(title)) {
    return 'ar';
  }
  if (/[\u3040-\u30FF\u4E00-\u9FAF]/.test(title)) {
    return 'ja';
  }
  return '';
}

export function seedEdgeCache(
  videoId: string,
  title: string,
  subtitles: SubtitleLine[],
  language?: string
): void {
  if (!videoId || !Array.isArray(subtitles) || subtitles.length === 0) return;
  fetch('/api/cache', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      videoId,
      title: title || `YouTube Video (${videoId})`,
      subtitles,
      ...(language ? { language } : {})
    })
  }).catch(() => {});
}

interface ExtensionSubtitleResponse {
  ok: boolean;
  videoId?: string;
  version?: string;
  lang?: string;
  trackKind?: string;
  title?: string;
  xml?: string;
  error?: string;
  timedOut?: boolean;
}

export function requestExtensionSubtitles(params: {
  videoId: string;
  title?: string;
  lang?: string;
  hasExtension?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ExtensionSubtitleResponse> {
  const {
    videoId,
    title = '',
    lang = '',
    hasExtension = false,
    timeoutMs = 12000,
    signal
  } = params;

  return new Promise<ExtensionSubtitleResponse>((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, error: 'Cancelled' });
      return;
    }

    const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;
    let activeTimeoutMs = hasExtension ? timeoutMs : Math.min(1800, timeoutMs);
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      window.removeEventListener('message', listener);
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = (res: ExtensionSubtitleResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const armTimer = (ms: number) => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        finish({
          ok: false,
          timedOut: true,
          error: hasExtension
            ? `Extension timed out after ${Math.round(ms / 1000)}s`
            : 'Extension not detected'
        });
      }, ms);
    };

    const onAbort = () => {
      finish({ ok: false, error: 'Cancelled' });
    };

    const listener = (event: MessageEvent) => {
      if (event.source !== window || !event.data) return;
      // If extension announces readiness while waiting on short grace timer, extend to full timeoutMs
      if (event.data.type === 'TOOLKER_EXTENSION_READY' && activeTimeoutMs < timeoutMs) {
        activeTimeoutMs = timeoutMs;
        armTimer(timeoutMs);
        return;
      }
      if (event.data.type === 'TOOLKER_RES_SUBTITLES' && event.data.requestId === reqId) {
        finish(event.data as ExtensionSubtitleResponse);
      }
    };

    window.addEventListener('message', listener);
    signal?.addEventListener('abort', onAbort, { once: true });
    armTimer(activeTimeoutMs);

    window.postMessage({ type: 'TOOLKER_EXTENSION_PING' }, '*');
    window.postMessage(
      {
        type: 'TOOLKER_REQ_SUBTITLES',
        videoId,
        requestId: reqId,
        title,
        lang
      },
      '*'
    );
  });
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function combineSignalWithTimeout(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };
}

export async function fetchSubtitlesWithDiagnostics(
  options: FetchSubtitlesOptions
): Promise<SubtitleFetchResult> {
  const {
    videoId,
    title = '',
    lang,
    hasExtension = false,
    extensionVersion = null,
    pollMaxAttempts = 12,
    pollIntervalMs = 2000,
    enableLocalDaemon = false,
    enableGeminiFallback = true,
    signal,
    onProgress
  } = options;

  // Pass only explicit requested lang to extension so authoritative audioTracks metadata takes priority
  const explicitLang = lang || '';
  const effectiveLang = explicitLang || inferLanguageHint(title);
  const attempts: SubtitleAttempt[] = [];
  let cloudPending = false;

  // 0. Check window.name bookmarklet payload (0ms)
  try {
    if (typeof window !== 'undefined' && window.name && window.name.startsWith('TOOLKER_DATA:')) {
      const payloadStr = decodeURIComponent(escape(atob(window.name.replace('TOOLKER_DATA:', ''))));
      const payload = JSON.parse(payloadStr);
      if (payload.v === videoId) {
        const rawSubs = payload.xml
          ? parseTranscriptXml(payload.xml)
          : Array.isArray(payload.subtitles)
          ? payload.subtitles
          : [];
        const clean = reconstructSubtitlesSemantically(rawSubs);
        if (clean.length > 0) {
          window.name = '';
          attempts.push({ step: 'bookmarklet', ok: true, detail: `Loaded ${clean.length} cues` });
          return {
            subtitles: clean,
            source: 'bookmarklet',
            language: payload.lang || effectiveLang,
            title: payload.title || title,
            attempts
          };
        }
      }
    }
  } catch (_) {}

  if (signal?.aborted) {
    return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
  }

  // 0.5. Companion Extension (residential fetch)
  onProgress?.('🧩 Checking Companion Extension (residential IP)...');
  const extResult = await requestExtensionSubtitles({
    videoId,
    title,
    lang: explicitLang,
    hasExtension,
    timeoutMs: 12000,
    signal
  });

  if (signal?.aborted) {
    return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
  }

  if (extResult.ok && extResult.xml) {
    const parsed = parseTranscriptXml(extResult.xml);
    const clean = reconstructSubtitlesSemantically(parsed);
    if (clean.length > 0) {
      const resolvedTitle = extResult.title || title || `YouTube Video (${videoId})`;
      const resolvedLang = extResult.lang || effectiveLang;
      attempts.push({ step: 'extension', ok: true, detail: `Extracted ${clean.length} cues (${resolvedLang || 'auto'})` });
      seedEdgeCache(videoId, resolvedTitle, clean, resolvedLang);
      return {
        subtitles: clean,
        source: 'extension',
        language: resolvedLang,
        trackKind: extResult.trackKind,
        title: extResult.title || title,
        attempts
      };
    }
    attempts.push({ step: 'extension', ok: false, detail: 'Extension returned captions that parsed to 0 cues' });
  } else {
    attempts.push({
      step: 'extension',
      ok: false,
      detail: extResult.error || 'Extension did not return captions'
    });
  }

  // 1. Primary Edge Extractor (/api/transcript)
  onProgress?.('⚡ Extracting dialogue via Cloudflare Edge...');
  const edgeTimeout = combineSignalWithTimeout(25000, signal);
  try {
    const res = await fetch(`/api/transcript?v=${videoId}&_t=${Date.now()}`, {
      signal: edgeTimeout.signal
    });
    if (res.ok) {
      const data: any = await res.json();
      if (data.ok && Array.isArray(data.subtitles) && data.subtitles.length > 0) {
        const clean = reconstructSubtitlesSemantically(data.subtitles);
        if (clean.length > 0) {
          attempts.push({ step: 'edge', ok: true, detail: `Loaded ${clean.length} cues` });
          return {
            subtitles: clean,
            source: 'edge',
            language: data.language || effectiveLang,
            title: data.title || title,
            attempts
          };
        }
      }
      if (data.pending) {
        cloudPending = true;
        recentlyDispatchedExtract.set(videoId, Date.now());
      }
      attempts.push({ step: 'edge', ok: false, detail: data.error || 'Edge returned 0 captions' });
    } else {
      attempts.push({ step: 'edge', ok: false, detail: `Edge HTTP ${res.status}` });
    }
  } catch (err: any) {
    if (signal?.aborted) {
      edgeTimeout.cleanup();
      return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
    }
    attempts.push({ step: 'edge', ok: false, detail: err?.message || 'Edge request failed' });
  } finally {
    edgeTimeout.cleanup();
  }

  // 1.5. Optional local extractor daemon (only when not on HTTPS)
  if (enableLocalDaemon && typeof window !== 'undefined' && window.location.protocol !== 'https:') {
    const localTimeout = combineSignalWithTimeout(4500, signal);
    try {
      const localRes = await fetch(`http://127.0.0.1:38472/transcript?v=${videoId}`, {
        signal: localTimeout.signal
      });
      if (localRes.ok) {
        const localData: any = await localRes.json();
        if (localData.ok && Array.isArray(localData.subtitles) && localData.subtitles.length > 0) {
          const clean = reconstructSubtitlesSemantically(localData.subtitles);
          if (clean.length > 0) {
            attempts.push({ step: 'local', ok: true, detail: `Loaded ${clean.length} cues` });
            return { subtitles: clean, source: 'local', language: localData.language || effectiveLang, attempts };
          }
        }
      }
    } catch (_) {
    } finally {
      localTimeout.cleanup();
    }
  }

  // 2. Static pre-cached asset
  try {
    const staticRes = await fetch(`/transcripts/${videoId}.json?_t=${Date.now()}`, { signal });
    const contentType = staticRes.headers.get('content-type') || '';
    if (staticRes.ok && contentType.includes('application/json')) {
      const staticData: any = await staticRes.json();
      if (staticData.ok && Array.isArray(staticData.subtitles) && staticData.subtitles.length > 0) {
        const clean = reconstructSubtitlesSemantically(staticData.subtitles);
        if (clean.length > 0) {
          attempts.push({ step: 'static', ok: true, detail: `Loaded ${clean.length} cues` });
          return {
            subtitles: clean,
            source: 'static',
            language: staticData.language || effectiveLang,
            title: staticData.title || title,
            attempts
          };
        }
      }
    }
  } catch (_) {}

  // 3. Crowdsourced Edge Cache
  try {
    const cacheRes = await fetch(`/api/cache?v=${videoId}&_t=${Date.now()}`, { signal });
    const cacheType = cacheRes.headers.get('content-type') || '';
    if (cacheRes.ok && cacheType.includes('application/json')) {
      const cacheData: any = await cacheRes.json();
      if (cacheData.ok && Array.isArray(cacheData.subtitles) && cacheData.subtitles.length > 0) {
        const clean = reconstructSubtitlesSemantically(cacheData.subtitles);
        if (clean.length > 0) {
          attempts.push({ step: 'cache', ok: true, detail: `Loaded ${clean.length} cues` });
          return {
            subtitles: clean,
            source: 'cache',
            language: cacheData.language || effectiveLang,
            title: cacheData.title || title,
            attempts
          };
        }
      }
    }
  } catch (_) {}

  if (signal?.aborted) {
    return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
  }

  // 4. Check existing GitHub Cloud Extractor artifact
  onProgress?.('☁️ Checking cloud transcript cache...');
  try {
    const extCheckRes = await fetch(`/api/extract?v=${videoId}&_t=${Date.now()}`, { signal });
    const extType = extCheckRes.headers.get('content-type') || '';
    if (extCheckRes.ok && extType.includes('application/json')) {
      const extData: any = await extCheckRes.json();
      if (extData.ok && Array.isArray(extData.subtitles) && extData.subtitles.length > 0) {
        const clean = reconstructSubtitlesSemantically(extData.subtitles);
        if (clean.length > 0) {
          attempts.push({ step: 'extract_get', ok: true, detail: `Loaded ${clean.length} cues` });
          return {
            subtitles: clean,
            source: 'extract',
            language: extData.language || effectiveLang,
            title: extData.title || title,
            attempts
          };
        }
      }
    }
  } catch (_) {}

  // 5. Trigger Cloud Actions Runner (deduplicated) + Cancellable Poll
  let shouldPollExtract = false;
  const lastDispatchedAt = recentlyDispatchedExtract.get(videoId) || 0;
  const wasRecentlyDispatched = Date.now() - lastDispatchedAt < EXTRACT_DEDUP_WINDOW_MS;

  if (wasRecentlyDispatched) {
    shouldPollExtract = true;
    cloudPending = true;
    attempts.push({ step: 'extract_post', ok: true, detail: 'Cloud runner already queued; polling' });
  } else {
    onProgress?.('🚀 Launching autonomous cloud runner...');
    try {
      const postRes = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId, ...(effectiveLang ? { lang: effectiveLang } : {}) }),
        signal
      });
      const postType = postRes.headers.get('content-type') || '';
      if (postRes.ok && postType.includes('application/json')) {
        const postData: any = await postRes.json();
        if (postData.ok && postData.ready && Array.isArray(postData.subtitles) && postData.subtitles.length > 0) {
          const clean = reconstructSubtitlesSemantically(postData.subtitles);
          if (clean.length > 0) {
            attempts.push({ step: 'extract_post', ok: true, detail: `Ready immediately (${clean.length} cues)` });
            return {
              subtitles: clean,
              source: 'extract',
              language: postData.language || effectiveLang,
              attempts
            };
          }
        }
        if (postData.ok && (postData.queued || postData.pending)) {
          recentlyDispatchedExtract.set(videoId, Date.now());
          shouldPollExtract = true;
          cloudPending = true;
          attempts.push({ step: 'extract_post', ok: true, detail: 'Cloud runner queued' });
        } else {
          attempts.push({ step: 'extract_post', ok: false, detail: postData.error || 'Cloud dispatch rejected' });
        }
      } else {
        attempts.push({ step: 'extract_post', ok: false, detail: `Cloud dispatch HTTP ${postRes.status}` });
      }
    } catch (err: any) {
      if (signal?.aborted) {
        return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
      }
      attempts.push({ step: 'extract_post', ok: false, detail: err?.message || 'Cloud dispatch failed' });
    }
  }

  if (shouldPollExtract && pollMaxAttempts > 0) {
    const totalSec = Math.round((pollMaxAttempts * pollIntervalMs) / 1000);
    for (let p = 0; p < pollMaxAttempts; p++) {
      const elapsedSec = Math.round(((p + 1) * pollIntervalMs) / 1000);
      onProgress?.(`⏳ Cloud runner extracting captions (${elapsedSec}s / ${totalSec}s)...`);
      const slept = await abortableSleep(pollIntervalMs, signal);
      if (!slept || signal?.aborted) {
        return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
      }
      try {
        const pollRes = await fetch(`/api/extract?v=${videoId}&_t=${Date.now()}`, { signal });
        const pollType = pollRes.headers.get('content-type') || '';
        if (pollRes.ok && pollType.includes('application/json')) {
          const pData: any = await pollRes.json();
          if (pData.ok && Array.isArray(pData.subtitles) && pData.subtitles.length > 0) {
            const clean = reconstructSubtitlesSemantically(pData.subtitles);
            if (clean.length > 0) {
              attempts.push({ step: 'extract_poll', ok: true, detail: `Loaded ${clean.length} cues` });
              return {
                subtitles: clean,
                source: 'extract',
                language: pData.language || effectiveLang,
                title: pData.title || title,
                attempts
              };
            }
          }
        }
      } catch (_) {
        if (signal?.aborted) {
          return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
        }
      }
    }
    attempts.push({ step: 'extract_poll', ok: false, detail: `Cloud runner still running after ${totalSec}s` });
  }

  // 6. Ultimate Safety Net: Server-side Gemini AI YouTube Transcription (/api/gemini mode: 'transcribe')
  if (enableGeminiFallback && !signal?.aborted) {
    onProgress?.('🎙️ YouTube captions unavailable — generating accurate transcript via Gemini AI...');
    const geminiTimeout = combineSignalWithTimeout(45000, signal);
    try {
      const gemRes = await fetch('/api/gemini', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'transcribe',
          videoId,
          youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
          ...(effectiveLang ? { lang: effectiveLang } : {}),
          ...(title ? { title } : {})
        }),
        signal: geminiTimeout.signal
      });
      const gemType = gemRes.headers.get('content-type') || '';
      if (gemRes.ok && gemType.includes('application/json')) {
        const gemData: any = await gemRes.json();
        if (gemData.ok && Array.isArray(gemData.subtitles) && gemData.subtitles.length > 0) {
          const clean = reconstructSubtitlesSemantically(gemData.subtitles);
          if (clean.length > 0) {
            const resolvedLang = gemData.language || effectiveLang;
            attempts.push({ step: 'gemini', ok: true, detail: `Transcribed ${clean.length} cues via Gemini AI` });
            seedEdgeCache(videoId, title || `YouTube Video (${videoId})`, clean, resolvedLang);
            return {
              subtitles: clean,
              source: 'gemini',
              language: resolvedLang,
              trackKind: 'ai_gemini',
              title,
              attempts
            };
          }
        }
        attempts.push({ step: 'gemini', ok: false, detail: gemData.error || 'Gemini AI returned 0 cues' });
      } else {
        attempts.push({ step: 'gemini', ok: false, detail: `Gemini API HTTP ${gemRes.status}` });
      }
    } catch (err: any) {
      if (signal?.aborted) {
        geminiTimeout.cleanup();
        return { subtitles: [], source: 'none', error: 'Sync cancelled', attempts };
      }
      attempts.push({ step: 'gemini', ok: false, detail: err?.message || 'Gemini AI transcription failed' });
    } finally {
      geminiTimeout.cleanup();
    }
  }

  // Build accurate, transparent diagnostic message
  const extAttempt = attempts.find(a => a.step === 'extension');
  const gemAttempt = attempts.find(a => a.step === 'gemini');
  let errorSummary = '';

  if (hasExtension && !isExtensionVersionSupported(extensionVersion)) {
    errorSummary = `Extension v${extensionVersion || 'unknown'} is outdated (v${MIN_EXTENSION_VERSION}+ required for YouTube Origin fix). Reload the extension in chrome://extensions and click RE-SYNC.`;
  } else if (hasExtension && extAttempt && !extAttempt.ok) {
    const extra = gemAttempt && !gemAttempt.ok ? ` | AI fallback: ${gemAttempt.detail}` : '';
    errorSummary = `Extension: ${extAttempt.detail}${extra}. You can paste transcript or upload SRT below.`;
  } else if (cloudPending) {
    errorSummary = `Cloud runner is still processing${gemAttempt && !gemAttempt.ok ? ` (${gemAttempt.detail})` : ''}. You can load the video to wait in Studio, paste transcript, or use the Bookmarklet.`;
  } else {
    errorSummary = gemAttempt && !gemAttempt.ok
      ? `No captions extracted (${gemAttempt.detail}). Paste transcript or upload SRT below.`
      : 'No captions extracted for this video. Paste transcript or upload SRT below.';
  }

  return {
    subtitles: [],
    source: 'none',
    error: errorSummary,
    pending: cloudPending,
    attempts
  };
}

const translationMemoryCache = new Map<string, Record<string, string>>();

/**
 * Lazily translates subtitle cues into 'fr' or 'en' via /api/gemini (mode: 'translate_cues')
 * while keeping original cue IDs and timestamps intact.
 */
export async function fetchCueTranslations(
  videoId: string,
  targetLang: 'fr' | 'en',
  cues: SubtitleLine[]
): Promise<Record<string, string>> {
  if (!cues || cues.length === 0) return {};

  const cacheKey = `${videoId || 'custom'}:${targetLang}`;
  const memCached = translationMemoryCache.get(cacheKey);
  if (memCached && cues.every(c => Boolean(memCached[c.id]))) {
    return memCached;
  }

  const merged: Record<string, string> = { ...(memCached || {}) };
  const chunkSize = 80;

  for (let i = 0; i < cues.length; i += chunkSize) {
    const slice = cues
      .slice(i, i + chunkSize)
      .filter(c => c.id && c.text && !merged[c.id])
      .map(c => ({ id: c.id, text: c.text }));

    if (slice.length === 0) continue;

    const res = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'translate_cues',
        videoId,
        targetLang,
        cues: slice
      })
    });

    if (!res.ok) {
      throw new Error(`Translation request failed (HTTP ${res.status})`);
    }

    const data: any = await res.json();
    if (!data?.ok || !data?.translations || typeof data.translations !== 'object') {
      throw new Error(data?.error || 'Translation response was empty');
    }

    for (const [id, text] of Object.entries(data.translations)) {
      if (typeof text === 'string' && text.trim()) {
        merged[id] = text.trim();
      }
    }
  }

  if (Object.keys(merged).length > 0) {
    translationMemoryCache.set(cacheKey, merged);
  }

  return merged;
}
