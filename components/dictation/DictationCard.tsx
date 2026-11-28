import React from 'react';
import { DictationItem } from '../../types';
import ShadowMicButton from './ShadowMicButton';

interface DictationCardProps {
  item: DictationItem;
  currentIndex: number;
  totalCount: number;
  isPlayingAudio?: boolean;
  onPlayAudio?: () => void;
  showWordHint?: boolean;
  onToggleWordHint?: () => void;
}

/**
 * Formats phonetic syllables, highlighting capitalized stressed syllables (e.g. "spuh-SIF-ik")
 */
export const renderPhoneticSyllables = (pronunciation?: string) => {
  if (!pronunciation) return null;

  // Split by hyphens or spaces to style stressed syllables
  const parts = pronunciation.split(/([ -])/);

  return (
    <span className="font-mono tracking-wide text-sm sm:text-base">
      {parts.map((part, idx) => {
        const isUppercase = part.length > 1 && part === part.toUpperCase() && /[A-Z]/.test(part);
        if (isUppercase) {
          return (
            <span 
              key={idx} 
              className="font-extrabold text-[#cf573c] bg-[#cf573c]/15 px-1.5 py-0.5 rounded border border-[#cf573c] shadow-[1px_1px_0px_#cf573c]"
              title="Stressed syllable"
            >
              {part}
            </span>
          );
        }
        return (
          <span key={idx} className="text-[#1c1d20] font-bold">
            {part}
          </span>
        );
      })}
    </span>
  );
};

export const DictationCard: React.FC<DictationCardProps> = ({
  item,
  currentIndex,
  totalCount = 10,
  isPlayingAudio = false,
  onPlayAudio,
  showWordHint = false,
  onToggleWordHint
}) => {
  const currentStep = currentIndex + 1;
  const formattedStepNumber = currentStep.toString().padStart(2, '0');
  const formattedTotalNumber = totalCount.toString().padStart(2, '0');

  // Word definition or translation
  const displayDefinition = item.definition || item.translation || 'Listen carefully and spell the word.';
  const displayIcon = item.icon || '🎯';

  return (
    <div className="w-full max-w-2xl bg-[#ebe6d8] text-[#1c1d20] rounded-2xl p-5 sm:p-7 border-2 border-[#1c1d20] shadow-[5px_5px_0px_#18191c] relative transition-all duration-300">
      
      {/* Chassis Corner Screws */}
      <div className="absolute top-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] leading-none select-none">+</div>
      <div className="absolute top-2 right-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] leading-none select-none">+</div>
      <div className="absolute bottom-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] leading-none select-none">+</div>
      <div className="absolute bottom-2 right-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] leading-none select-none">+</div>

      {/* TOP BAR */}
      <div className="flex items-center justify-between gap-3 mb-5 sm:mb-6">
        <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap">
          <div className="border-2 border-[#cf573c] text-[#cf573c] bg-[#cf573c]/10 px-3 py-1 rounded-full text-[10px] sm:text-[11px] font-mono font-bold tracking-wider uppercase shadow-[1px_1px_0px_#cf573c] flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-[#cf573c] animate-pulse" />
            {totalCount}-WORD CHALLENGE
          </div>
          <span className="font-mono text-[10px] sm:text-xs font-bold tracking-wider text-[#5c5950] uppercase">
            CAN YOU GET {totalCount}/{totalCount}?
          </span>
        </div>

        {/* Counter Top-Right */}
        <div className="font-mono text-xs sm:text-sm font-bold tracking-wider text-[#1c1d20] bg-[#e4dfd3] px-2.5 py-1 rounded-md border-2 border-[#1c1d20] shadow-[1px_1px_0px_#1c1d20] shrink-0">
          <span className="text-[#cf573c]">{formattedStepNumber}</span> / {formattedTotalNumber}
        </div>
      </div>

      {/* MAIN CONTENT AREA */}
      <div className="flex items-start justify-between gap-4 mb-4 sm:mb-6">
        <div className="flex-1 min-w-0 pr-2">
          
          {/* Main Word */}
          <div className="flex items-center gap-2.5 sm:gap-3 mb-2 flex-wrap">
            <h2 className="text-3xl sm:text-5xl font-bold tracking-tight text-[#1c1d20] font-sans drop-shadow-sm truncate">
              {showWordHint ? item.word : (
                <span className="tracking-widest font-mono text-2xl sm:text-4xl text-[#1c1d20]">
                  {item.word.split('').map((_, i) => (i === 0 ? item.word[0] : '•')).join('')}
                </span>
              )}
            </h2>

            {/* Audio speaker button (Read) */}
            {onPlayAudio && (
              <button
                onClick={onPlayAudio}
                disabled={isPlayingAudio}
                title="Play pronunciation (Listen)"
                className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl border-2 border-[#1c1d20] shadow-[2px_2px_0px_#1c1d20] flex items-center justify-center transition-all active:translate-y-0.5 active:shadow-none ${
                  isPlayingAudio 
                    ? 'bg-[#cf573c] text-white shadow-none' 
                    : 'bg-[#e4dfd3] text-[#1c1d20] hover:bg-[#c5bfb0]'
                }`}
              >
                {isPlayingAudio ? (
                  <svg className="w-4 h-4 sm:w-5 sm:h-5 animate-pulse" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4 sm:w-5 sm:h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                )}
              </button>
            )}

            {/* Shadowing button */}
            <ShadowMicButton variant="input" targetText={item.word} />

            {/* Hint reveal toggle */}
            {onToggleWordHint && (
              <button
                onClick={onToggleWordHint}
                title={showWordHint ? "Hide word spelling" : "Peek word spelling"}
                className="text-[10px] sm:text-xs font-mono uppercase font-bold px-2.5 py-1.5 rounded-lg bg-[#e4dfd3] text-[#1c1d20] hover:bg-[#c5bfb0] border-2 border-[#1c1d20] shadow-[2px_2px_0px_#1c1d20] transition-all active:translate-y-0.5 active:shadow-none"
              >
                {showWordHint ? "Hide 👁️" : "Peek 👁️"}
              </button>
            )}
          </div>

          {/* Definition / Meaning */}
          <p className="text-sm sm:text-base font-medium text-[#4d4a43] tracking-normal leading-relaxed">
            {displayDefinition}
          </p>
        </div>

        {/* Right Icon Badge (Dartboard / Target) */}
        <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-[#e4dfd3] border-2 border-[#1c1d20] shadow-[2px_2px_0px_#1c1d20] flex items-center justify-center shrink-0 text-xl sm:text-2xl select-none">
          {displayIcon}
        </div>
      </div>

      {/* HORIZONTAL DIVIDER LINE */}
      <div className="w-full h-[2px] bg-[#1c1d20]/20 my-3 sm:my-4" />

      {/* PRONUNCIATION LINE & COUNTER */}
      <div className="flex items-center justify-between gap-3 mb-4 sm:mb-5">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase font-bold text-[#5c5950] tracking-wider shrink-0">
            SAY IT:
          </span>
          <div className="flex items-center gap-2">
            {renderPhoneticSyllables(item.pronunciation)}
          </div>
        </div>

        <div className="font-mono text-[11px] sm:text-xs font-bold text-[#5c5950] uppercase tracking-widest shrink-0">
          {currentStep} OF {totalCount}
        </div>
      </div>

      {/* SEGMENTED PROGRESS BAR */}
      <div className="w-full flex items-center gap-1.5 sm:gap-2">
        {Array.from({ length: totalCount }).map((_, idx) => {
          const isDone = idx < currentStep;
          const isCurrent = idx === currentStep - 1;
          return (
            <div
              key={idx}
              className={`h-2 rounded-full flex-1 transition-all duration-300 ${
                isCurrent 
                  ? 'bg-[#cf573c] border border-[#1c1d20] shadow-[1px_1px_0px_#18191c]' 
                  : isDone 
                    ? 'bg-[#3d7a4d] border border-[#1c1d20]' 
                    : 'bg-[#c5bfb0] border border-[#7a776e]'
              }`}
            />
          );
        })}
      </div>

    </div>
  );
};

export default DictationCard;
