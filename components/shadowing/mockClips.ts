import { ShadowingClip, SubtitleLine } from '../../types';

// Utility functions kept for creating custom clips or fallbacks
export const interpolateWords = (text: string, start: number, end: number) => {
  const words = text.split(' ').filter(Boolean);
  const duration = Math.max(0.2, end - start);
  const timePerWord = duration / words.length;
  
  let currentStart = start;
  return words.map(w => {
    const wordEnd = currentStart + timePerWord;
    const wordObj = { text: w, start: currentStart, end: wordEnd };
    currentStart = wordEnd;
    return wordObj;
  });
};

const COMMON_ABBREVIATIONS = new Set([
  'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'sr.', 'jr.', 'vs.', 'etc.',
  'approx.', 'apt.', 'dept.', 'est.', 'u.s.', 'u.k.', 'e.g.', 'i.e.'
]);

export const reconstructSubtitlesSemantically = (lines: SubtitleLine[]): SubtitleLine[] => {
  if (!lines || lines.length === 0) return [];

  // 1. Flatten all word tokens
  const rawWords: { text: string; start: number; end: number }[] = [];
  for (const line of lines) {
    if (line.words && line.words.length > 0) {
      for (const w of line.words) {
        if (w && w.text) {
          rawWords.push({
            text: w.text,
            start: Number(w.start) || line.start,
            end: Number(w.end) || line.end
          });
        }
      }
    } else if (line.text && line.text.trim()) {
      const split = interpolateWords(line.text.trim(), line.start, line.end);
      for (const w of split) {
        rawWords.push(w);
      }
    }
  }

  if (rawWords.length === 0) return lines;

  // 2. Clean word tokens: strip sound tags, music symbols, speaker prefixes, decode entities
  const cleanWords: { text: string; start: number; end: number }[] = [];
  let prevText = '';
  let prevEnd = -1;

  for (const w of rawWords) {
    let t = decodeEntities(w.text)
      .replace(/<[^>]+>/g, '')
      .replace(/^[>\s]+/, '')
      .trim();

    // Strip [music], (applause), etc.
    if (/^\[.*?\]$/.test(t) || /^\(.*?\)$/.test(t)) continue;

    // Strip music notes ♪ ♫
    t = t.replace(/[♪♫]/g, '').trim();
    if (!t) continue;

    // Only deduplicate overlapping rolling ASR duplicates (never delete valid repeated words like "Nous nous")
    const wClean = t.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    const pClean = prevText.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    if (wClean && wClean === pClean && prevEnd >= 0 && w.start < prevEnd - 0.05) {
      prevEnd = Math.max(prevEnd, w.end);
      continue;
    }

    cleanWords.push({
      text: t,
      start: w.start,
      end: w.end
    });
    prevText = t;
    prevEnd = w.end;
  }

  if (cleanWords.length === 0) return [];

  // 3. Assemble into single, complete sentences ending with terminal punctuation
  const terminalPunctRegex = /[.?!؟。！？…]["'”’»)]?$/u;
  const sentences: SubtitleLine[] = [];
  let currentWords: { text: string; start: number; end: number }[] = [];

  for (let i = 0; i < cleanWords.length; i++) {
    const word = cleanWords[i];
    currentWords.push({ ...word });
    const isLast = i === cleanWords.length - 1;

    // Sentence termination check (Unicode-aware)
    const endsWithTerminal = terminalPunctRegex.test(word.text) && !COMMON_ABBREVIATIONS.has(word.text.toLowerCase());
    
    // Natural pause check: only break on speech pause if no punctuation for 8+ words
    let isPause = false;
    if (i < cleanWords.length - 1) {
      const gap = cleanWords[i + 1].start - word.end;
      if (gap >= 1.5 && currentWords.length >= 8) {
        isPause = true;
      }
    }

    // Only force-break if a single sentence exceeds 35 words without punctuation
    const isRunaway = currentWords.length >= 35;
    const shouldBreak = isLast || endsWithTerminal || isPause || isRunaway;

    if (shouldBreak && currentWords.length > 0) {
      // Monotonize word timestamps ONLY within this individual sentence (preserves true video sync)
      for (let j = 1; j < currentWords.length; j++) {
        if (currentWords[j].start < currentWords[j - 1].start) {
          currentWords[j].start = currentWords[j - 1].end;
        }
        if (currentWords[j].end <= currentWords[j].start) {
          currentWords[j].end = Math.round((currentWords[j].start + 0.25) * 100) / 100;
        }
      }
      let sentenceText = currentWords.map(w => w.text).join(' ').trim();

      // Ensure first character is uppercase
      if (sentenceText.length > 0) {
        sentenceText = sentenceText.charAt(0).toUpperCase() + sentenceText.slice(1);
        currentWords[0].text = currentWords[0].text.charAt(0).toUpperCase() + currentWords[0].text.slice(1);
      }

      // Guarantee ending with terminal punctuation
      if (!terminalPunctRegex.test(sentenceText)) {
        sentenceText = sentenceText.replace(/[,;:\-–—]+$/u, '') + '.';
        const lastIdx = currentWords.length - 1;
        currentWords[lastIdx].text = currentWords[lastIdx].text.replace(/[,;:\-–—]+$/u, '') + '.';
      }

      const sStart = Math.round(currentWords[0].start * 100) / 100;
      const sEnd = Math.max(Math.round(currentWords[currentWords.length - 1].end * 100) / 100, sStart + 0.5);

      sentences.push({
        id: `cue-${sentences.length + 1}`,
        start: sStart,
        end: sEnd,
        text: sentenceText,
        words: [...currentWords],
        translation: ''
      });
      currentWords = [];
    }
  }

  // 5. Ensure non-overlapping sentence timestamps
  for (let i = 0; i < sentences.length - 1; i++) {
    if (sentences[i].end > sentences[i + 1].start) {
      sentences[i].end = sentences[i + 1].start;
    }
    if (sentences[i].end <= sentences[i].start) {
      sentences[i].end = Math.round((sentences[i].start + 0.5) * 100) / 100;
    }
  }

  return sentences;
};

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

export function parseTranscriptXml(raw: string): SubtitleLine[] {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];

  // 1. JSON3 / JSON subtitle payloads
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && Array.isArray(parsed.events)) {
        const jsonWords: { text: string; start: number; end: number }[] = [];
        for (const ev of parsed.events) {
          if (!ev || !Array.isArray(ev.segs) || ev.segs.length === 0) continue;
          const evStartMs = Number(ev.tStartMs) || 0;
          const evDurMs = Math.max(200, Number(ev.dDurationMs) || 2500);
          const segsWithText = ev.segs
            .map((seg: any) => ({
              text: decodeEntities(String(seg?.utf8 ?? '').replace(/<[^>]+>/g, '')).trim(),
              offsetMs: typeof seg?.tOffsetMs === 'number' ? seg.tOffsetMs : null
            }))
            .filter((s: { text: string }) => s.text && !/^\[.*?\]$/.test(s.text) && !/^\(.*?\)$/.test(s.text));

          if (segsWithText.length === 0) continue;

          const evWords: { text: string; start: number; end: number }[] = [];
          for (let i = 0; i < segsWithText.length; i++) {
            const seg = segsWithText[i];
            const segStartMs = seg.offsetMs !== null
              ? evStartMs + seg.offsetMs
              : evStartMs + (i / segsWithText.length) * evDurMs;
            const nextSegStartMs = (i + 1 < segsWithText.length && segsWithText[i + 1].offsetMs !== null)
              ? evStartMs + segsWithText[i + 1].offsetMs!
              : evStartMs + evDurMs;
            const segEndMs = Math.max(segStartMs + 150, Math.min(evStartMs + evDurMs, nextSegStartMs));
            const tokens = seg.text.split(/\s+/).filter(Boolean);
            const tokDur = (segEndMs - segStartMs) / Math.max(tokens.length, 1);
            tokens.forEach((tok: string, idx: number) => {
              const wStart = Math.round((segStartMs + idx * tokDur) / 10) / 100;
              const wEnd = Math.round((segStartMs + (idx + 1) * tokDur) / 10) / 100;
              evWords.push({ text: tok, start: wStart, end: Math.max(wEnd, wStart + 0.1) });
            });
          }
          jsonWords.push(...evWords);
        }
        if (jsonWords.length > 0) {
          return reconstructSubtitlesSemantically([{
            id: 'json3-raw',
            start: jsonWords[0].start,
            end: jsonWords[jsonWords.length - 1].end,
            text: jsonWords.map(w => w.text).join(' '),
            words: jsonWords
          }]);
        }
        return [];
      }
      if (Array.isArray(parsed) && parsed.length > 0) {
        return reconstructSubtitlesSemantically(parsed);
      }
      if (parsed && Array.isArray(parsed.subtitles) && parsed.subtitles.length > 0) {
        return reconstructSubtitlesSemantically(parsed.subtitles);
      }
    } catch (_) {}
  }

  // 2. WebVTT / SRT fallback when input is timecoded text rather than YouTube XML
  const looksLikeTimedXml = /<(?:p|text|transcript|timedtext)\b/i.test(trimmed);
  if (!looksLikeTimedXml && (/^WEBVTT/i.test(trimmed) || /(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{2,3}\s*-->/m.test(trimmed))) {
    return parseRawSRTtoSubtitles(trimmed);
  }

  let allWords: { text: string; start: number; end: number }[] = [];

  // 3. srv3 XML (<p ...> with arbitrary attribute order + non-reused <s> regex)
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pMatch: RegExpExecArray | null;

  while ((pMatch = pRegex.exec(trimmed)) !== null) {
    const pAttrs = pMatch[1] || '';
    const inner = (pMatch[2] || '').trim();
    if (!inner || (inner.startsWith('[') && inner.endsWith(']'))) continue;

    const tAttr = pAttrs.match(/\bt=["'](\d+(?:\.\d+)?)["']/i);
    const dAttr = pAttrs.match(/\bd=["'](\d+(?:\.\d+)?)["']/i);
    if (!tAttr && !dAttr) continue;

    const pStartMs = tAttr ? parseFloat(tAttr[1]) : 0;
    const pDurMs = dAttr ? parseFloat(dAttr[1]) : 2500;
    const pEndSec = Math.round((pStartMs + pDurMs) / 10) / 100;

    const sRegex = /<s\b([^>]*)>([\s\S]*?)<\/s>/gi;
    const pWords: { text: string; start: number; end: number }[] = [];
    let sMatch: RegExpExecArray | null;
    let hasS = false;

    while ((sMatch = sRegex.exec(inner)) !== null) {
      hasS = true;
      const sAttrs = sMatch[1] || '';
      const sTAttr = sAttrs.match(/\bt=["'](\d+(?:\.\d+)?)["']/i);
      const sOffsetMs = sTAttr ? parseFloat(sTAttr[1]) : 0;
      const wordText = decodeEntities((sMatch[2] || '').replace(/<[^>]+>/g, '')).trim();
      if (!wordText || /^\[.*?\]$/.test(wordText) || /^\(.*?\)$/.test(wordText)) continue;

      const sStart = Math.round((pStartMs + sOffsetMs) / 10) / 100;
      const tokens = wordText.split(/\s+/).filter(Boolean);
      const tokDur = Math.max(0.15, Math.min(0.35, (pEndSec - sStart) / Math.max(tokens.length, 1)));
      tokens.forEach((tok, idx) => {
        const wStart = Math.round((sStart + idx * tokDur) * 100) / 100;
        pWords.push({
          text: tok,
          start: wStart,
          end: Math.round((wStart + tokDur) * 100) / 100
        });
      });
    }

    if (hasS) {
      // Bound each word's end cleanly to the next word within the same <p> so fast adjacent words never appear overlapping
      for (let i = 0; i < pWords.length - 1; i++) {
        if (pWords[i + 1].start > pWords[i].start) {
          pWords[i].end = Math.min(pWords[i].end, pWords[i + 1].start);
        }
      }
      allWords.push(...pWords);
    } else {
      const text = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).trim();
      if (text && !/^\[.*?\]$/.test(text) && !/^\(.*?\)$/.test(text)) {
        const start = Math.round(pStartMs / 10) / 100;
        const dur = Math.round(pDurMs / 10) / 100;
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
    }
  }

  // 4. Classic <text start="..." dur="..."> XML fallback (attribute-order independent)
  if (allWords.length === 0) {
    const classicRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = classicRegex.exec(trimmed)) !== null) {
      const attrs = cMatch[1] || '';
      const startAttr = attrs.match(/\bstart=["']([\d.]+)["']/i);
      if (!startAttr) continue;
      const durAttr = attrs.match(/\bdur=["']([\d.]+)["']/i);
      const start = parseFloat(startAttr[1]);
      const dur = durAttr ? parseFloat(durAttr[1]) : 2.5;
      const text = decodeEntities((cMatch[2] || '').replace(/<[^>]+>/g, ' ')).trim();
      if (!text || (text.startsWith('[') && text.endsWith(']'))) continue;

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
  }

  // 5. Standalone <s> tags outside <p> fallback
  if (allWords.length === 0) {
    const standaloneSRegex = /<s\b([^>]*)>([\s\S]*?)<\/s>/gi;
    let sMatch: RegExpExecArray | null;
    let seqIdx = 0;
    while ((sMatch = standaloneSRegex.exec(trimmed)) !== null) {
      const sAttrs = sMatch[1] || '';
      const tAttr = sAttrs.match(/\bt=["'](\d+(?:\.\d+)?)["']/i);
      const wordText = decodeEntities((sMatch[2] || '').replace(/<[^>]+>/g, ' ')).trim();
      if (!wordText || /^\[.*?\]$/.test(wordText) || /^\(.*?\)$/.test(wordText)) continue;
      const baseStart = tAttr ? Math.round(parseFloat(tAttr[1]) / 10) / 100 : Math.round(seqIdx * 0.45 * 100) / 100;
      const tokens = wordText.split(/\s+/).filter(Boolean);
      tokens.forEach((tok, idx) => {
        const wStart = Math.round((baseStart + idx * 0.3) * 100) / 100;
        allWords.push({ text: tok, start: wStart, end: Math.round((wStart + 0.3) * 100) / 100 });
        seqIdx++;
      });
    }
  }

  if (allWords.length === 0) {
    return !looksLikeTimedXml && trimmed.includes('-->') ? parseRawSRTtoSubtitles(trimmed) : [];
  }

  const terminalPunctRegex = /[.?!؟。！？…]["'”’»)]?$/u;
  const sentences: SubtitleLine[] = [];
  let currentWords: { text: string; start: number; end: number }[] = [];

  for (let i = 0; i < allWords.length; i++) {
    const word = allWords[i];
    currentWords.push(word);

    const hasEndPunct = terminalPunctRegex.test(word.text);
    const isPause = i < allWords.length - 1 && (allWords[i + 1].start - word.end > 0.8);
    const isTooLong = currentWords.length > 20;
    const isLast = i === allWords.length - 1;

    let shouldBreak = isLast || hasEndPunct;
    if (!shouldBreak && (isPause || isTooLong) && currentWords.length >= 5) {
      shouldBreak = true;
    }

    if (shouldBreak && currentWords.length > 0) {
      const start = currentWords[0].start;
      const end = currentWords[currentWords.length - 1].end;
      const text = currentWords.map(w => w.text).join(' ');
      sentences.push({
        id: `yt-xml-${sentences.length + 1}`,
        start,
        end: Math.max(end, start + 0.5),
        text,
        words: [...currentWords],
        translation: ""
      });
      currentWords = [];
    }
  }

  return reconstructSubtitlesSemantically(sentences);
}

export const parseRawSRTtoSubtitles = (rawText: string): SubtitleLine[] => {
  if (!rawText || !rawText.trim()) return [];

  // Check if XML format (only when not SRT/VTT timecoded)
  if (!rawText.includes('-->') && /<(?:p|text|transcript|timedtext|s)\b/i.test(rawText)) {
    return parseTranscriptXml(rawText);
  }

  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const cleaned = normalized.replace(/^WEBVTT[^\n]*\n+/i, '').trim();
  const blocks = cleaned.split(/\n\s*\n/);
  const results: SubtitleLine[] = [];

  blocks.forEach((block, index) => {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) return;

    const timecodeIndex = lines.findIndex(l => 
      l.includes('-->') || 
      /(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{2,3}\s*,\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{2,3}/.test(l)
    );
    if (timecodeIndex === -1) return;

    const timecodeLine = lines[timecodeIndex];
    const textLines = lines.slice(timecodeIndex + 1).join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();

    if (!textLines) return;

    const timeMatch = timecodeLine.match(/(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{2,3})\s*(?:-->|,)\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{2,3})/);

    if (timeMatch) {
      const startH = timeMatch[1] ? parseInt(timeMatch[1], 10) : 0;
      const startM = parseInt(timeMatch[2], 10);
      const startS = parseInt(timeMatch[3], 10);
      const startMsStr = timeMatch[4].padEnd(3, '0').slice(0, 3);
      const startMs = parseInt(startMsStr, 10);

      const endH = timeMatch[5] ? parseInt(timeMatch[5], 10) : 0;
      const endM = parseInt(timeMatch[6], 10);
      const endS = parseInt(timeMatch[7], 10);
      const endMsStr = timeMatch[8].padEnd(3, '0').slice(0, 3);
      const endMs = parseInt(endMsStr, 10);

      const startTime = Math.round(((startH * 3600) + (startM * 60) + startS + (startMs / 1000)) * 100) / 100;
      const endTime = Math.round(((endH * 3600) + (endM * 60) + endS + (endMs / 1000)) * 100) / 100;

      results.push({
        id: `cue-${index + 1}`,
        start: startTime,
        end: Math.max(endTime, startTime + 0.5),
        text: textLines,
        words: interpolateWords(textLines, startTime, Math.max(endTime, startTime + 0.5)),
        translation: ""
      });
    }
  });

  return reconstructSubtitlesSemantically(results);
};

export const parsePlainTextToSubtitles = (text: string, baseStartSeconds: number = 0, secondsPerLine: number = 4.5): SubtitleLine[] => {
  const lines = text
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 0 && !/^\d+$/.test(l));

  let currentStart = baseStartSeconds;
  const res = lines.map((line, idx) => {
    const matchTime = line.match(/^\[?(\d{1,2}):(\d{2})\]?\s*(.*)$/);
    let lineText = line;
    let start = currentStart;
    let dur = secondsPerLine;

    if (matchTime) {
      const mins = parseInt(matchTime[1], 10);
      const secs = parseInt(matchTime[2], 10);
      start = mins * 60 + secs;
      lineText = matchTime[3];
    }

    const end = Math.round((start + dur) * 100) / 100;
    currentStart = end + 0.5;

    return {
      id: `custom-line-${idx + 1}`,
      start: Math.round(start * 100) / 100,
      end,
      text: lineText,
      words: interpolateWords(lineText, start, end),
      translation: ""
    };
  });
  return reconstructSubtitlesSemantically(res);
};

export const parseUniversalSubtitles = (input: string): SubtitleLine[] => {
  if (!input || !input.trim()) return [];
  const trimmed = input.trim();

  // 1. JSON (including YouTube JSON3 events)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && Array.isArray(parsed.events)) {
        return parseTranscriptXml(trimmed);
      }
      if (Array.isArray(parsed) && parsed.length > 0) {
        return reconstructSubtitlesSemantically(parsed);
      }
      if (parsed && Array.isArray(parsed.subtitles) && parsed.subtitles.length > 0) {
        return reconstructSubtitlesSemantically(parsed.subtitles);
      }
    } catch (_) {}
  }

  // 2. XML
  if (!trimmed.includes('-->') && /<(?:p|text|transcript|timedtext|s)\b/i.test(trimmed)) {
    return parseTranscriptXml(trimmed);
  }

  // 3. SRT / VTT
  if (trimmed.includes('-->')) {
    return parseRawSRTtoSubtitles(trimmed);
  }

  // 4. YouTube Transcript format (timestamp lines followed by text, or inline timestamp)
  const lines = trimmed.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const timeRegex = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/;
  const inlineTimeRegex = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.+)$/;

  const cues: { start: number; text: string }[] = [];
  let pendingTime: number | null = null;

  for (const line of lines) {
    const inlineMatch = line.match(inlineTimeRegex);
    if (inlineMatch) {
      const h = inlineMatch[1] ? parseInt(inlineMatch[1], 10) : 0;
      const m = parseInt(inlineMatch[2], 10);
      const s = parseInt(inlineMatch[3], 10);
      const timeInSec = h * 3600 + m * 60 + s;
      cues.push({ start: timeInSec, text: inlineMatch[4].trim() });
      pendingTime = null;
      continue;
    }

    const timeMatch = line.match(timeRegex);
    if (timeMatch) {
      const h = timeMatch[1] ? parseInt(timeMatch[1], 10) : 0;
      const m = parseInt(timeMatch[2], 10);
      const s = parseInt(timeMatch[3], 10);
      pendingTime = h * 3600 + m * 60 + s;
      continue;
    }

    if (pendingTime !== null) {
      cues.push({ start: pendingTime, text: line });
      pendingTime = null;
    } else if (cues.length > 0) {
      cues[cues.length - 1].text += ' ' + line;
    }
  }

  if (cues.length > 0) {
    const subLines: SubtitleLine[] = [];
    for (let i = 0; i < cues.length; i++) {
      const start = cues[i].start;
      const nextStart = (i < cues.length - 1) ? cues[i + 1].start : start + 4.5;
      const end = Math.max(start + 0.5, nextStart);
      subLines.push({
        id: `cue-${i + 1}`,
        start,
        end,
        text: cues[i].text,
        words: interpolateWords(cues[i].text, start, end)
      });
    }
    return reconstructSubtitlesSemantically(subLines);
  }

  return parsePlainTextToSubtitles(trimmed);
};

export const PRESET_CLIPS: ShadowingClip[] = [];
