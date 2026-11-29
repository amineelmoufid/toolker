// Cloudflare Pages Function: /api/cache
// Durable Edge + KV Caching for YouTube Subtitles

import {
  corsOptionsResponse,
  hasValidSubtitles,
  isValidVideoId,
  jsonResponse,
  readTranscriptFromGitHubRaw,
  readTranscriptFromKV,
  readTranscriptFromStatic,
  writeTranscriptToKV
} from './_shared';

function getCacheKey(requestUrl: string, videoId: string): Request {
  return new Request(new URL(`/api/cache?v=${videoId}`, requestUrl).toString());
}

export const onRequestOptions = async () => corsOptionsResponse('GET, POST, OPTIONS');

export const onRequestGet = async (context: any) => {
  const url = new URL(context.request.url);
  const videoId = url.searchParams.get('v') || url.searchParams.get('videoId');

  if (!isValidVideoId(videoId)) {
    return jsonResponse({ ok: false, error: "Invalid videoId" }, 400);
  }

  const cacheHeaders = { 'Cache-Control': 'public, max-age=604800, s-maxage=604800' };

  // 1. Durable Cloudflare KV (global across all edge POPs)
  const kvHit = await readTranscriptFromKV(context.env, videoId);
  if (kvHit) {
    return jsonResponse(kvHit, 200, cacheHeaders);
  }

  // 2. Per-POP Cloudflare Cache API
  try {
    if (typeof caches !== 'undefined' && (caches as any).default) {
      const cache = (caches as any).default;
      const hit = await cache.match(getCacheKey(context.request.url, videoId));
      if (hit) {
        return hit;
      }
    }
  } catch (_) {}

  // 3. Local static pre-generated asset (/transcripts/${videoId}.json)
  const staticHit = await readTranscriptFromStatic(context.request.url, videoId);
  if (staticHit) {
    return jsonResponse(staticHit, 200, cacheHeaders);
  }

  // 4. GitHub Raw CDN
  const ghHit = await readTranscriptFromGitHubRaw(videoId);
  if (ghHit) {
    return jsonResponse(ghHit, 200, cacheHeaders);
  }

  // Always return HTTP 200 on miss so SPA proxy rewrites never return index.html
  return jsonResponse({
    ok: false,
    cached: false,
    videoId,
    subtitles: []
  }, 200, { 'Cache-Control': 'no-store' });
};

export const onRequestPost = async (context: any) => {
  try {
    const body: any = await context.request.json();
    const videoId = body?.videoId;
    const title = body?.title;
    const language = body?.language || body?.lang;
    const trackKind = body?.trackKind;
    const source = body?.source;
    const subtitles = body?.subtitles;

    if (!isValidVideoId(videoId) || !hasValidSubtitles({ subtitles })) {
      return jsonResponse({ ok: false, error: "Invalid payload" }, 400);
    }

    const payload = {
      ok: true,
      videoId,
      title: title || `YouTube Video (${videoId})`,
      ...(language ? { language } : {}),
      trackKind: trackKind || 'cached',
      subtitles,
      source: source || 'crowdsourced_durable_cache',
      cachedAt: new Date().toISOString()
    };

    const durable = await writeTranscriptToKV(context.env, videoId, payload);

    const edgeRes = jsonResponse(payload, 200, {
      'Cache-Control': 'public, max-age=31536000, s-maxage=31536000'
    });

    try {
      if (typeof caches !== 'undefined' && (caches as any).default) {
        const cache = (caches as any).default;
        await cache.put(getCacheKey(context.request.url, videoId), edgeRes.clone());
      }
    } catch (_) {}

    return jsonResponse({
      ok: true,
      durable,
      cached: true,
      videoId,
      count: subtitles.length
    }, 200, { 'Cache-Control': 'no-store' });
  } catch (err: any) {
    return jsonResponse({ ok: false, error: err?.message || "Failed to cache" }, 500);
  }
};
