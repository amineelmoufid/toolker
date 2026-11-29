// Cloudflare Pages Function: /api/extract
// Dispatches GitHub Actions autonomous runner and checks durable/static/GitHub transcript caches

import {
  corsOptionsResponse,
  dispatchGitHubExtraction,
  isValidVideoId,
  jsonResponse,
  readTranscriptFromGitHubApi,
  readTranscriptFromKV,
  readTranscriptFromStatic,
  writeTranscriptToKV
} from './_shared';

async function findExistingTranscript(context: any, videoId: string): Promise<any | null> {
  const staticData = await readTranscriptFromStatic(context.request.url, videoId);
  if (staticData) return staticData;

  const kvData = await readTranscriptFromKV(context.env, videoId);
  if (kvData) return kvData;

  const ghData = await readTranscriptFromGitHubApi(context.env, videoId);
  if (ghData) {
    if (context.waitUntil) {
      context.waitUntil(writeTranscriptToKV(context.env, videoId, ghData));
    } else {
      await writeTranscriptToKV(context.env, videoId, ghData);
    }
    return ghData;
  }

  return null;
}

export const onRequestOptions = async () => corsOptionsResponse('GET, POST, OPTIONS');

export const onRequestGet = async (context: any) => {
  const url = new URL(context.request.url);
  const videoId = url.searchParams.get('videoId') || url.searchParams.get('v');
  if (!isValidVideoId(videoId)) {
    return jsonResponse({ ok: false, error: "Invalid videoId" }, 400);
  }

  const existing = await findExistingTranscript(context, videoId);
  if (existing) {
    return jsonResponse(existing, 200, { 'Cache-Control': 'no-cache' });
  }

  // Return 200 pending so polling stays clean without console 404 noise
  return jsonResponse({ ok: false, pending: true }, 200, { 'Cache-Control': 'no-store' });
};

export const onRequestPost = async (context: any) => {
  try {
    const body: any = await context.request.json();
    const videoId = body?.videoId || body?.v;
    const lang = typeof body?.lang === 'string' ? body.lang.trim() : '';

    if (!isValidVideoId(videoId)) {
      return jsonResponse({ ok: false, error: "Invalid YouTube video ID. Must be 11 characters." }, 400);
    }

    // 1. Return immediately if already available in static, KV, or GitHub
    const existing = await findExistingTranscript(context, videoId);
    if (existing) {
      return jsonResponse({
        ok: true,
        ready: true,
        videoId,
        title: existing.title,
        language: existing.language,
        trackKind: existing.trackKind,
        subtitles: existing.subtitles
      });
    }

    // 2. Dispatch GitHub Actions workflow and await confirmation
    const dispatch = await dispatchGitHubExtraction(context.env, videoId, lang);
    if (dispatch.queued) {
      return jsonResponse({
        ok: true,
        queued: true,
        videoId,
        pollUrl: `/api/extract?v=${videoId}`,
        message: "Cloud extractor launched. Polling for transcript."
      });
    }

    return jsonResponse({
      ok: false,
      error: dispatch.error || "Failed to dispatch GitHub extraction workflow."
    }, 500);
  } catch (err: any) {
    return jsonResponse({ ok: false, error: err?.message || "Invalid request" }, 500);
  }
};
