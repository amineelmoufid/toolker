import React, { useRef, useState } from 'react';
import { CaptionDisplayLang, SubtitleLine } from '../../types';
import VideoDictationInput, { DictationMaskMode } from './VideoDictationInput';
import { stopAllAudio } from '../../utils/audio';

interface SubtitleStageProps {
  subtitles: SubtitleLine[];
  currentTime: number;
  onSelectLine: (line: SubtitleLine) => void;
  isLineByLine?: boolean;
  activeSentenceIndex?: number;
  // Dictation mode props
  isDictationMode: boolean;
  onToggleDictationMode: () => void;
  maskMode: DictationMaskMode;
  onToggleMaskMode: () => void;
  showTranslation: boolean;
  onToggleTranslation: () => void;
  captionLang?: CaptionDisplayLang;
  onSelectCaptionLang?: (lang: CaptionDisplayLang) => void;
  isTranslatingCaption?: boolean;
  translatingTargetLang?: CaptionDisplayLang | null;
  captionTranslations?: { fr?: Record<string, string>; en?: Record<string, string> };
  onLineCompleted: (line: SubtitleLine) => void;
  onReplayLine: () => void;
  isSyncing?: boolean;
  syncError?: string | null;
  onOpenLibrary?: () => void;
  onExportToReader?: () => void;
}

const SubtitleStage: React.FC<SubtitleStageProps> = ({
  subtitles,
  currentTime,
  onSelectLine,
  isLineByLine,
  activeSentenceIndex,
  isDictationMode,
  onToggleDictationMode,
  maskMode,
  onToggleMaskMode,
  showTranslation,
  onToggleTranslation,
  captionLang = 'orig',
  onSelectCaptionLang,
  isTranslatingCaption = false,
  translatingTargetLang = null,
  captionTranslations,
  onLineCompleted,
  onReplayLine,
  isSyncing = false,
  syncError = null,
  onOpenLibrary,
  onExportToReader
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [playingTtsKey, setPlayingTtsKey] = useState<'primary' | 'secondary' | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);

  const handlePlayTts = (e: React.MouseEvent, text: string, lang: 'fr' | 'en', key: 'primary' | 'secondary') => {
    e.stopPropagation();
    const cleanText = (text || '').trim();
    if (!cleanText) return;

    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
    }
    stopAllAudio();

    if (playingTtsKey === key) {
      setPlayingTtsKey(null);
      return;
    }

    setPlayingTtsKey(key);
    const url = `/api/tts?lang=${encodeURIComponent(lang)}&text=${encodeURIComponent(cleanText)}`;
    const audio = new Audio(url);
    ttsAudioRef.current = audio;

    audio.onended = () => {
      setPlayingTtsKey(null);
      ttsAudioRef.current = null;
    };
    audio.onerror = () => {
      setPlayingTtsKey(null);
      ttsAudioRef.current = null;
    };
    audio.play().catch(() => {
      setPlayingTtsKey(null);
      ttsAudioRef.current = null;
    });
  };

  // If subtitles array is empty, show loading or error buffer
  if (!subtitles || subtitles.length === 0) {
    return (
      <div 
        ref={containerRef}
        className="flex-1 w-full flex flex-col items-center justify-center p-6 text-center"
      >
        <div className="w-full max-w-lg bg-[#16171a] rounded-lg border-2 border-[#1c1d20] shadow-[inset_2px_2px_5px_rgba(0,0,0,0.8)] p-6 sm:p-8 flex flex-col items-center justify-center">
          {syncError ? (
            <>
              <div className="w-12 h-12 rounded-full bg-red-950/40 border border-red-500/40 flex items-center justify-center mb-3">
                <span className="text-xl">⚠️</span>
              </div>
              <h3 className="font-mono text-xs sm:text-sm font-bold text-[#ebe6d8] uppercase tracking-wider mb-2">
                No Subtitles Detected
              </h3>
              <p className="font-mono text-[11px] text-[#a09c91] max-w-md leading-relaxed mb-4">
                {syncError}
              </p>
              {onOpenLibrary && (
                <button
                  type="button"
                  onClick={onOpenLibrary}
                  className="bg-[#cf573c] hover:bg-[#a83f2a] text-[#ebe6d8] border-2 border-[#1c1d20] shadow-[2px_2px_0px_#18191c] px-4 py-2 rounded-md font-mono text-xs font-bold uppercase transition-all active:translate-y-0.5 active:shadow-[0px_0px_0px_#18191c]"
                >
                  CHOOSE ANOTHER CLIP 🎬
                </button>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 mb-3">
                <div className="w-3 h-3 rounded-full bg-[#cf573c] animate-ping" />
                <span className="font-mono text-xs sm:text-sm font-bold text-[#ebe6d8] uppercase tracking-wider">
                  {isSyncing ? "EXTRACTING SUBTITLES VIA CLOUD RUNNER..." : "AWAITING VIDEO SUBTITLES..."}
                </span>
              </div>
              <p className="font-mono text-[11px] sm:text-xs text-[#a09c91] max-w-md leading-relaxed mb-4">
                Synchronizing authentic speech dialogue with word-level accuracy. Timed cues will appear automatically.
              </p>
              <div className="w-48 h-1.5 bg-[#24252a] rounded-full overflow-hidden">
                <div className="h-full bg-[#cf573c] animate-pulse w-full rounded-full" />
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  // 1. Determine active line:
  let currentIndex = -1;
  if (isLineByLine && typeof activeSentenceIndex === 'number' && activeSentenceIndex >= 0 && activeSentenceIndex < subtitles.length) {
    // Deterministic Line-by-Line lock: directly bind to activeSentenceIndex
    currentIndex = activeSentenceIndex;
  } else {
    // Continuous mode tracking: smoothly tracks audio cue and inter-caption scene
    const activeLineIdx = subtitles.findIndex((line, idx) => {
      const nextLine = subtitles[idx + 1];
      const thresholdEnd = nextLine ? nextLine.start : (line.end + 1.2);
      return currentTime >= line.start - 0.12 && currentTime < thresholdEnd;
    });

    let effectiveIdx = activeLineIdx;
    if (effectiveIdx === -1 && subtitles.length > 0) {
      if (currentTime < subtitles[0].start) {
        effectiveIdx = 0; // Show first sentence awaiting onset
      } else {
        // Keep displaying the line that just completed until the next starts
        for (let i = subtitles.length - 1; i >= 0; i--) {
          if (currentTime >= subtitles[i].start) {
            effectiveIdx = i;
            break;
          }
        }
      }
    }
    currentIndex = effectiveIdx !== -1 ? effectiveIdx : (subtitles.length > 0 ? 0 : -1);
  }

  const activeLine = currentIndex !== -1 ? subtitles[currentIndex] : null;

  const getTranslatedText = (line: SubtitleLine | null, lang: CaptionDisplayLang): string | null => {
    if (!line || lang === 'orig') return null;
    const fromMap = captionTranslations?.[lang]?.[line.id];
    if (fromMap && fromMap.trim()) return fromMap.trim();
    const fromLine = line.translations?.[lang];
    return fromLine && fromLine.trim() ? fromLine.trim() : null;
  };

  const getDisplayLineText = (line: SubtitleLine): string => {
    return getTranslatedText(line, captionLang) || line.text;
  };

  const activeTranslatedText = getTranslatedText(activeLine, captionLang);

  // Upcoming lines after the active line (rendered in continuous mode)
  const upcomingLines = currentIndex !== -1 ? subtitles.slice(currentIndex + 1, currentIndex + 4) : [];


  return (
    <div 
      ref={containerRef}
      className="flex-1 w-full flex flex-col gap-3.5 sm:gap-6"
    >
      {/* 1. ACTIVE SUBTITLE CONTAINER PILL (Brutalist Terminal) */}
      <div className={`w-full relative bg-[#16171a] rounded-lg border-2 ${isDictationMode ? 'border-[#3d7a4d]' : 'border-[#1c1d20]'} shadow-[inset_2px_2px_5px_rgba(0,0,0,0.8)] flex flex-col p-3.5 sm:p-6 min-h-[140px] sm:min-h-[175px] transition-colors duration-300`}>
        
        {/* Terminal Header */}
        <div className="flex flex-wrap items-center justify-between w-full mb-2.5 sm:mb-4 gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span className={`w-1.5 h-1.5 rounded-full ${isDictationMode ? 'bg-[#3d7a4d]' : (activeLine && currentTime > activeLine.end + 0.35) ? 'bg-[#eab308]' : 'bg-[#cf573c]'} animate-pulse`} />
            <span className={`font-mono text-[8.5px] sm:text-[9px] font-bold tracking-widest ${isDictationMode ? 'text-[#3d7a4d]' : (activeLine && currentTime > activeLine.end + 0.35) ? 'text-[#eab308]' : 'text-[#cf573c]'} uppercase`}>
              {isDictationMode 
                ? 'DICTATION TYPING BUFFER' 
                : isLineByLine
                  ? `SENTENCE [${(currentIndex + 1)}/${subtitles.length}] // SPACE: REPLAY | ->: NEXT`
                  : (activeLine && currentTime > activeLine.end + 0.35) 
                    ? 'SCENE CONTINUES // SPACE: REPLAY | ->: NEXT' 
                    : 'TARGET SENTENCE BUFFER'}
            </span>
          </div>

          {/* Dictation & Caption Language Controls Strip */}
          <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
            {/* 2-Way Caption Language Switcher (ORIG | FR/EN) */}
            {onSelectCaptionLang && (
              <div
                className="inline-flex items-center rounded border border-[#3e4049] bg-[#24252a] overflow-hidden"
                role="group"
                aria-label="Caption Language Switcher"
              >
                <button
                  type="button"
                  onClick={() => onSelectCaptionLang('orig')}
                  disabled={isTranslatingCaption && captionLang !== 'orig'}
                  title="Original Spoken Language (Karaoke)"
                  className={`text-[8.5px] sm:text-[9px] font-mono font-bold uppercase px-1.5 sm:px-2 py-0.5 transition-all active:scale-95 ${
                    captionLang === 'orig'
                      ? 'bg-[#cf573c] text-white'
                      : 'text-[#a09c91] hover:text-[#ebe6d8] hover:bg-[#2d2f36]'
                  }`}
                >
                  ORIG
                </button>
                <button
                  type="button"
                  onClick={() => onSelectCaptionLang('en')}
                  disabled={isTranslatingCaption && captionLang === 'orig'}
                  title="Bilingual French & English Captions"
                  className={`text-[8.5px] sm:text-[9px] font-mono font-bold uppercase px-1.5 sm:px-2 py-0.5 transition-all active:scale-95 ${
                    captionLang !== 'orig'
                      ? 'bg-[#cf573c] text-white'
                      : 'text-[#a09c91] hover:text-[#ebe6d8] hover:bg-[#2d2f36]'
                  } ${isTranslatingCaption ? 'animate-pulse' : ''}`}
                >
                  {isTranslatingCaption ? 'FR/EN…' : 'FR/EN'}
                </button>
              </div>
            )}

            {/* 1-Click Export Subtitles to Reader */}
            {onExportToReader && (
              <button
                type="button"
                onClick={onExportToReader}
                title="Export all extracted subtitles to Reader (1-Click)"
                className="text-[8.5px] sm:text-[9px] font-mono font-bold uppercase px-2 py-0.5 rounded border border-[#3e4049] bg-[#24252a] text-[#a09c91] hover:text-[#ebe6d8] hover:border-[#386b52] hover:bg-[#1a2e22] transition-all active:scale-95 flex items-center gap-1"
              >
                <span>📖</span>
                <span><span className="hidden sm:inline">EXPORT TO </span>READER</span>
              </button>
            )}

            {/* Dictation Mode Toggle */}
            <button
              type="button"
              onClick={onToggleDictationMode}
              title={isDictationMode ? "Switch to Karaoke Subtitles" : "Activate Dictation & Typing Mode"}
              className={`text-[8.5px] sm:text-[9px] font-mono font-bold uppercase px-2 py-0.5 rounded border transition-all active:scale-95 flex items-center gap-1 ${
                isDictationMode
                  ? 'bg-[#3d7a4d] text-white border-[#3d7a4d] shadow-[0_0_8px_rgba(61,122,77,0.7)]'
                  : 'bg-[#24252a] text-[#a09c91] border-[#3e4049] hover:text-[#ebe6d8]'
              }`}
            >
              <span>⌨️</span>
              <span>DICTATION {isDictationMode ? 'ON' : 'OFF'}</span>
            </button>

            {/* Mask Style Toggle (Asterisks vs Blur) */}
            {isDictationMode && (
              <button
                type="button"
                onClick={onToggleMaskMode}
                title="Switch between Asterisks (*) and Blur Style"
                className="text-[8.5px] sm:text-[9px] font-mono font-bold uppercase px-2 py-0.5 rounded border border-[#3e4049] bg-[#24252a] text-[#ebe6d8] hover:border-[#cf573c] transition-all active:scale-95"
              >
                {maskMode === 'asterisks' ? '* ASTERISKS' : '░ BLUR'}
              </button>
            )}

          </div>
        </div>

        {/* Terminal Body */}
        {activeLine ? (
          isDictationMode ? (
            <div className="w-full flex-1 flex flex-col justify-center">
              <VideoDictationInput
                targetText={activeLine.text}
                maskMode={maskMode}
                onSuccess={() => onLineCompleted(activeLine)}
                onReplayRequest={onReplayLine}
              />
              {captionLang !== 'orig' && activeTranslatedText && (
                <p className="mt-2 text-center font-mono text-[11px] sm:text-xs text-[#a09c91] leading-relaxed">
                  <span className="uppercase font-bold text-[#cf573c] mr-1">{captionLang}:</span>
                  {activeTranslatedText}
                </p>
              )}
            </div>
          ) : (
            <div 
              onClick={() => onSelectLine(activeLine)}
              className="w-full flex-1 flex flex-col justify-center cursor-pointer group"
              title="Tap to replay this sentence"
            >
              {captionLang !== 'orig' && (captionTranslations?.fr?.[activeLine.id] || captionTranslations?.en?.[activeLine.id] || activeTranslatedText) ? (
                <div className="flex flex-col items-center justify-center text-center px-1.5 sm:px-2">
                  <div className="inline-flex items-center justify-center gap-2 flex-wrap">
                    <span className="font-mono text-base sm:text-xl font-bold tracking-wide leading-relaxed sm:leading-loose text-[#ebe8de]">
                      {captionTranslations?.fr?.[activeLine.id] || activeLine.text}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handlePlayTts(e, captionTranslations?.fr?.[activeLine.id] || activeLine.text, 'fr', 'primary')}
                      title="Listen (FR)"
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[9px] font-mono font-bold uppercase transition-all active:scale-95 ${
                        playingTtsKey === 'primary'
                          ? 'bg-[#cf573c] text-white border-[#cf573c] animate-pulse'
                          : 'bg-[#24252a]/90 text-[#a09c91] border-[#3e4049] hover:text-white hover:border-[#cf573c]'
                      }`}
                    >
                      <span>{playingTtsKey === 'primary' ? '⏹' : '🔊'}</span>
                      <span>FR</span>
                    </button>
                  </div>
                  <div className="mt-1.5 inline-flex items-center justify-center gap-1.5 flex-wrap">
                    <span className="font-mono text-[11px] sm:text-xs text-[#a09c91] leading-relaxed">
                      {captionTranslations?.en?.[activeLine.id] || activeTranslatedText || activeLine.text}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handlePlayTts(e, captionTranslations?.en?.[activeLine.id] || activeTranslatedText || activeLine.text, 'en', 'secondary')}
                      title="Listen (EN)"
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[8.5px] font-mono font-bold uppercase transition-all active:scale-95 ${
                        playingTtsKey === 'secondary'
                          ? 'bg-[#3d7a4d] text-white border-[#3d7a4d] animate-pulse'
                          : 'bg-[#24252a]/80 text-[#a09c91] border-[#3e4049] hover:text-white hover:border-[#3d7a4d]'
                      }`}
                    >
                      <span>{playingTtsKey === 'secondary' ? '⏹' : '🔊'}</span>
                      <span>EN</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap justify-center items-center gap-x-1 gap-y-1 sm:gap-y-1.5 font-mono text-base sm:text-xl font-bold tracking-wide leading-relaxed sm:leading-loose">
                  {activeLine.words && activeLine.words.length > 0 ? (
                    activeLine.words.map((w, idx) => {
                      const nextWord = activeLine.words![idx + 1];
                      const wordEnd = nextWord 
                        ? nextWord.start 
                        : w.end + 0.35;
                      const isWordActive = currentTime >= (w.start - 0.08) && currentTime < wordEnd;

                      return (
                        <span
                          key={idx}
                          className={`transition-colors duration-75 inline-block px-1.5 sm:px-2 py-0.5 rounded-sm ${
                            isWordActive
                              ? 'bg-[#cf573c] text-white shadow-[0_0_8px_rgba(207,87,60,0.8)]'
                              : 'text-[#ebe8de] bg-transparent'
                          }`}
                        >
                          {w.text}
                        </span>
                      );
                    })
                  ) : (
                    <span className="text-[#ebe8de] px-1.5 sm:px-2 py-0.5">{activeLine.text}</span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => handlePlayTts(e, activeLine.text, 'fr', 'primary')}
                    title="Listen with Reader TTS"
                    className={`ml-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[9px] font-mono font-bold uppercase transition-all active:scale-95 ${
                      playingTtsKey === 'primary'
                        ? 'bg-[#cf573c] text-white border-[#cf573c] animate-pulse'
                        : 'bg-[#24252a]/90 text-[#a09c91] border-[#3e4049] hover:text-white hover:border-[#cf573c]'
                    }`}
                  >
                    <span>{playingTtsKey === 'primary' ? '⏹' : '🔊'}</span>
                  </button>
                </div>
              )}


            </div>
          )
        ) : (
          <div className="w-full flex-1 flex items-center justify-center text-center">
            <span className="font-mono text-[9px] sm:text-[10px] text-[#4d4a43] tracking-wider uppercase">
              &gt; AWAITING SPEECH SEGMENT...
            </span>
          </div>
        )}
      </div>

      {/* 2. UPCOMING SUBTITLE LINES (or Line-by-Line Isolation Dock) */}
      {isLineByLine ? (
        <div className="w-full px-3 py-3 bg-[#16171a]/30 border border-[#24252a] rounded-lg flex items-center justify-between font-mono">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#3d7a4d] animate-pulse" />
            <span className="text-[10px] sm:text-[11px] font-bold text-[#a09c91] uppercase tracking-wider">
              Line-by-Line Isolation: Sentence {currentIndex + 1} of {subtitles.length}
            </span>
          </div>
          <span className="text-[9px] sm:text-[10px] text-[#7a776e] tracking-wider uppercase hidden sm:inline">
            [Space]: Replay • [→]: Next Sentence
          </span>
        </div>
      ) : (
        <div className="w-full px-1.5 sm:px-2 space-y-2.5 sm:space-y-4">
          {upcomingLines.map((line, idx) => {
            const opacityClasses = [
              'text-[#7a776e] hover:text-[#4d4a43]',
              'text-[#c5bfb0] hover:text-[#7a776e]',
              'text-[#d8d2c4] hover:text-[#c5bfb0]'
            ];

            return (
              <div
                key={line.id}
                onClick={() => onSelectLine(line)}
                className={`cursor-pointer transition-all duration-150 font-mono text-xs sm:text-sm font-bold tracking-wide flex items-center justify-between group border-l-2 border-transparent hover:border-[#cf573c] pl-2 ${
                  opacityClasses[idx] || 'text-[#d8d2c4]'
                }`}
                title="Click to jump video to this line"
              >
                <div className="flex flex-col">
                  <p className="leading-relaxed group-hover:translate-x-1 transition-transform">
                    {getDisplayLineText(line)}
                  </p>
                </div>
                <span className="text-[8.5px] sm:text-[9px] font-mono font-bold text-[#cf573c] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2">
                  ▶ JUMP
                </span>
              </div>
            );
          })}

          {upcomingLines.length === 0 && (
            <div className="pt-2 sm:pt-4 text-center text-[9px] sm:text-[10px] font-mono text-[#c5bfb0] uppercase tracking-wider">
              END OF CLIP DATA
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default SubtitleStage;
