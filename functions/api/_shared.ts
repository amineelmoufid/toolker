// Shared helpers for Cloudflare Pages Functions under /api/*

export const GITHUB_REPO = "amineelmoufid/toolker";

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-gemini-api-key',
  'Access-Control-Max-Age': '86400'
};

export function corsOptionsResponse(methods = 'GET, POST, OPTIONS'): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      'Access-Control-Allow-Methods': methods
    }
  });
}

export function jsonResponse(
  payload: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders
    }
  });
}

export function isValidVideoId(videoId: unknown): videoId is string {
  return typeof videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(videoId);
}

export function extractVideoId(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/(?:v=|\/shorts\/|\/live\/|\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

export function decodeBase64Utf8(base64Str: string): string {
  const clean = base64Str.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}

export function hasValidSubtitles(data: any): boolean {
  return Boolean(data && Array.isArray(data.subtitles) && data.subtitles.length > 0);
}

export function kvTranscriptKey(videoId: string): string {
  return `transcript:${videoId}`;
}

export async function readTranscriptFromKV(env: any, videoId: string): Promise<any | null> {
  if (!env?.TRANSCRIPTS_KV) return null;
  try {
    const data = await env.TRANSCRIPTS_KV.get(kvTranscriptKey(videoId), 'json');
    if (hasValidSubtitles(data)) {
      return { ...data, ok: true };
    }
  } catch (err) {
    console.warn('[TRANSCRIPTS_KV] read error:', err);
  }
  return null;
}

export async function writeTranscriptToKV(env: any, videoId: string, payload: any): Promise<boolean> {
  if (!env?.TRANSCRIPTS_KV || !hasValidSubtitles(payload)) return false;
  try {
    await env.TRANSCRIPTS_KV.put(kvTranscriptKey(videoId), JSON.stringify({ ...payload, ok: true }));
    return true;
  } catch (err) {
    console.warn('[TRANSCRIPTS_KV] write error:', err);
    return false;
  }
}

export async function readTranscriptFromStatic(requestUrl: string, videoId: string): Promise<any | null> {
  try {
    const staticUrl = new URL(`/transcripts/${videoId}.json`, requestUrl);
    const res = await fetch(staticUrl.toString());
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data: any = await res.json();
      if (hasValidSubtitles(data)) {
        return { ...data, ok: true };
      }
    }
  } catch (_) {}
  return null;
}

export async function readTranscriptFromGitHubRaw(videoId: string): Promise<any | null> {
  try {
    const url = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/public/transcripts/${videoId}.json?_t=${Date.now()}`;
    const res = await fetch(url);
    if (res.ok) {
      const data: any = await res.json();
      if (hasValidSubtitles(data)) {
        return { ...data, ok: true };
      }
    }
  } catch (_) {}
  return null;
}

export async function readTranscriptFromGitHubApi(env: any, videoId: string): Promise<any | null> {
  const pat = env?.GITHUB_PAT;
  if (!pat) return null;

  try {
    const ghApiUrl = `https://api.github.com/repos/${GITHUB_REPO}/contents/public/transcripts/${videoId}.json`;
    const res = await fetch(ghApiUrl, {
      headers: {
        'Authorization': `Bearer ${pat}`,
        'Accept': 'application/vnd.github.raw+json',
        'User-Agent': 'ToolkerApp'
      }
    });
    if (!res.ok) return null;

    const rawText = await res.text();
    const parsed: any = JSON.parse(rawText);

    if (hasValidSubtitles(parsed)) {
      return { ...parsed, ok: true };
    }

    // Fallback if upstream returned Contents metadata JSON with base64 content
    if (parsed && typeof parsed.content === 'string' && parsed.content.trim()) {
      const decoded = decodeBase64Utf8(parsed.content);
      const subData: any = JSON.parse(decoded);
      if (hasValidSubtitles(subData)) {
        return { ...subData, ok: true };
      }
    }
  } catch (err) {
    console.warn('[GitHub Contents] read error:', err);
  }
  return null;
}

export async function dispatchGitHubExtraction(
  env: any,
  videoId: string,
  lang = ''
): Promise<{ queued: boolean; status?: number; error?: string }> {
  const pat = env?.GITHUB_PAT;
  if (!pat) {
    return { queued: false, error: 'GITHUB_PAT secret is not configured' };
  }

  try {
    const dispatchUrl = `https://api.github.com/repos/${GITHUB_REPO}/dispatches`;
    const ghRes = await fetch(dispatchUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${pat}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'ToolkerApp',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        event_type: 'extract-transcript',
        client_payload: { videoId, lang }
      })
    });

    if (ghRes.status === 204 || ghRes.ok) {
      return { queued: true, status: ghRes.status };
    }
    const errText = await ghRes.text().catch(() => '');
    return {
      queued: false,
      status: ghRes.status,
      error: `GitHub Dispatch responded with status ${ghRes.status}: ${errText.slice(0, 200)}`
    };
  } catch (err: any) {
    return { queued: false, error: err?.message || 'GitHub Dispatch failed' };
  }
}

export async function fetchYouTubeTitle(videoId: string): Promise<string> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (res.ok) {
      const data: any = await res.json();
      if (data?.title) return data.title;
    }
  } catch (_) {}
  return `YouTube Video (${videoId})`;
}

export function interpolateWords(text: string, start: number, end: number) {
  const rawWords = text.trim().split(/\s+/).filter(Boolean);
  if (rawWords.length === 0) return [];
  const dur = Math.max(end - start, 0.4);
  const wordDur = dur / rawWords.length;
  return rawWords.map((w, idx) => ({
    text: w,
    start: Math.round((start + idx * wordDur) * 100) / 100,
    end: Math.round((start + (idx + 1) * wordDur) * 100) / 100
  }));
}

function repairJsonArray(raw: string): any[] | null {
  if (!raw || typeof raw !== 'string') return null;
  let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const startBracket = text.indexOf('[');
  if (startBracket === -1) return null;
  text = text.slice(startBracket);

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
  } catch (_) {}

  // Attempt truncation recovery up to the last complete object
  const lastObjEnd = text.lastIndexOf('}');
  if (lastObjEnd > 0) {
    const candidate = text.slice(0, lastObjEnd + 1).replace(/,\s*$/, '') + ']';
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {}
  }
  return null;
}

export async function transcribeYouTubeWithGeminiEdge(
  env: any,
  videoId: string,
  opts: {
    apiKey?: string;
    youtubeUrl?: string;
    lang?: string;
    title?: string;
    timeoutMs?: number;
  } = {}
): Promise<{
  ok: boolean;
  videoId: string;
  title?: string;
  language?: string;
  trackKind?: string;
  source?: string;
  subtitles?: any[];
  model?: string;
  error?: string;
}> {
  const apiKey = opts.apiKey || env?.GEMINI_API_KEY;
  if (!apiKey) {
    return { ok: false, videoId, error: 'GEMINI_API_KEY is not configured' };
  }

  const youtubeUrl = opts.youtubeUrl && opts.youtubeUrl.includes('youtu')
    ? opts.youtubeUrl
    : `https://www.youtube.com/watch?v=${videoId}`;

  const langHint = opts.lang ? ` (spoken language hint: ${opts.lang})` : '';
  const prompt = `You are an expert multilingual subtitle transcriber for language learning.
Transcribe ALL spoken dialogue in this YouTube video from start to finish in its EXACT ORIGINAL SPOKEN LANGUAGE${langHint} (e.g. French stays French, Arabic stays Arabic, English stays English — NEVER translate into another language).
Split into natural, complete sentence-level segments (around 5-16 words each) suitable for speech shadowing and dictation.
Return ONLY a valid JSON array of objects with these exact keys:
- "start": number (start time in seconds, float)
- "end": number (end time in seconds, float)
- "text": string (exact spoken dialogue in the video's original language)
- "language": string (ISO 639-1 code such as "fr", "en", "ar", "es", "de")`;

  const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-2.5-flash'];
  const timeoutMs = opts.timeoutMs ?? 25000;
  let lastError = 'Gemini transcription failed';

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            contents: [{
              parts: [
                { fileData: { fileUri: youtubeUrl, mimeType: 'video/*' } },
                { text: prompt }
              ]
            }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 16384,
              responseMimeType: 'application/json'
            }
          })
        });

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          lastError = `Model ${model} returned ${res.status}: ${errBody.slice(0, 200)}`;
          if ((res.status === 503 || res.status === 429) && attempt === 0) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          break;
        }

        const data: any = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = repairJsonArray(rawText);
        if (!parsed || parsed.length === 0) {
          lastError = `Model ${model} returned empty or unparseable subtitle array`;
          break;
        }

        const subtitles: any[] = [];
        let detectedLang = opts.lang || '';

        for (let idx = 0; idx < parsed.length; idx++) {
          const item = parsed[idx];
          const text = String(item?.text || '').trim();
          if (!text) continue;

          const rawStart = typeof item.start === 'number' ? item.start : parseFloat(item.start);
          const start = Number.isFinite(rawStart) ? Math.max(0, Math.round(rawStart * 100) / 100) : idx * 4.0;
          const rawEnd = typeof item.end === 'number' ? item.end : parseFloat(item.end);
          const endCandidate = Number.isFinite(rawEnd) ? Math.round(rawEnd * 100) / 100 : start + 3.5;
          const end = Math.max(endCandidate, Math.round((start + 0.5) * 100) / 100);

          if (!detectedLang && typeof item.language === 'string' && item.language.trim()) {
            detectedLang = item.language.trim().toLowerCase().split('-')[0];
          }

          subtitles.push({
            id: `ai-yt-${subtitles.length + 1}`,
            start,
            end,
            text,
            words: interpolateWords(text, start, end)
          });
        }

        if (subtitles.length === 0) {
          lastError = `Model ${model} produced 0 non-empty cues`;
          break;
        }

        // Normalize sequential non-overlapping boundaries
        for (let i = 0; i < subtitles.length - 1; i++) {
          if (subtitles[i].end > subtitles[i + 1].start) {
            subtitles[i].end = Math.max(subtitles[i].start + 0.2, subtitles[i + 1].start);
          }
        }

        const title = opts.title || await fetchYouTubeTitle(videoId);
        return {
          ok: true,
          videoId,
          title,
          language: detectedLang || 'en',
          trackKind: 'ai_gemini',
          source: 'gemini_ai',
          model,
          subtitles
        };
      } catch (err: any) {
        lastError = err?.message || `Model ${model} request error`;
        break;
      }
    }
  }

  return { ok: false, videoId, error: lastError };
}
