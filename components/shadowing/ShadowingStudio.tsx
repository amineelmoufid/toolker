import React, { useState, useRef, useEffect, useMemo } from 'react';
import { CaptionDisplayLang, ShadowingClip, SubtitleLine, AppMode } from '../../types';
import { reconstructSubtitlesSemantically, parseTranscriptXml } from './mockClips';
import {
  fetchCueTranslations,
  fetchSubtitlesWithDiagnostics,
  inferLanguageHint,
  seedEdgeCache
} from './transcriptSync';
import YouTubePlayer, { YouTubePlayerRef } from './YouTubePlayer';
import SubtitleStage from './SubtitleStage';
import ControlDock from './ControlDock';
import VideoLibraryModal from './VideoLibraryModal';
import CustomTimeline from './CustomTimeline';
import { useRoom } from '../../contexts/RoomContext';
import { calculateAuthoritativeTime } from '../../services/firebase';
import { RoomShareButton } from '../common/RoomShareButton';
import { SectionNavigator } from '../common/SectionNavigator';
import { blobToBase64, playStandardAudio, playStandardAudioWithProgress, stopAllAudio } from '../../utils/audio';

interface ShadowingStudioProps {
  onBack: () => void;
  onNavigate?: (mode: AppMode) => void;
}

const ShadowingStudio: React.FC<ShadowingStudioProps> = ({ onBack, onNavigate }) => {
  // Initialize state from local storage if available
  const [currentClip, setCurrentClip] = useState<ShadowingClip | null>(() => {
    try {
      const storedSession = localStorage.getItem('toolker_last_session');
      if (storedSession) {
        const parsed = JSON.parse(storedSession);
        if (parsed.clip && parsed.clip.youtubeId && parsed.clip.youtubeId !== 'qB254u2N5gQ') {
          return {
            ...parsed.clip,
            subtitles: reconstructSubtitlesSemantically(parsed.clip.subtitles || [])
          };
        }
      }
    } catch (e) {}

    // Fallback to first saved clip if it exists
    try {
      const storedClips = localStorage.getItem('toolker_saved_clips') || localStorage.getItem('toolker_custom_clips');
      if (storedClips) {
        const parsedClips = JSON.parse(storedClips);
        const validClip = parsedClips.find((c: any) => c.youtubeId && c.youtubeId !== 'qB254u2N5gQ');
        if (validClip) {
          return {
            ...validClip,
            subtitles: reconstructSubtitlesSemantically(validClip.subtitles || [])
          };
        }
      }
    } catch (e) {}

    return null;
  });
  
  const [currentTime, setCurrentTime] = useState<number>(() => {
    try {
      const stored = localStorage.getItem('toolker_last_session');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (typeof parsed.currentTime === 'number') return parsed.currentTime;
      }
    } catch (e) {}
    return 0;
  });

  const [duration, setDuration] = useState<number>(0);

  // Sync fallback duration from subtitles if YouTube player duration is unavailable or restricted
  useEffect(() => {
    if (currentClip && currentClip.subtitles && currentClip.subtitles.length > 0) {
      const last = currentClip.subtitles[currentClip.subtitles.length - 1];
      if (last.end && last.end > 0) {
        setDuration(prev => (prev > 0 ? prev : last.end));
      }
    }
  }, [currentClip]);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackMode, setPlaybackMode] = useState<'slow' | 'normal'>('normal');
  const [lineByLine, setLineByLine] = useState<boolean>(() => {
    try {
      return localStorage.getItem('toolker_yt_line_by_line') === 'true';
    } catch (e) {
      return false;
    }
  });
  
  // Dictation / Typing Mode States
  const [isDictationMode, setIsDictationMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('toolker_yt_dictation_mode') === 'true';
    } catch (e) {
      return false;
    }
  });

  const [maskMode, setMaskMode] = useState<'asterisks' | 'blur'>(() => {
    try {
      const stored = localStorage.getItem('toolker_yt_mask_mode');
      return (stored === 'blur' || stored === 'asterisks') ? stored : 'asterisks';
    } catch (e) {
      return 'asterisks';
    }
  });

  const [showTranslation, setShowTranslation] = useState<boolean>(() => {
    try {
      return localStorage.getItem('toolker_yt_show_translation') !== 'false';
    } catch (e) {
      return true;
    }
  });

  const [captionLang, setCaptionLang] = useState<CaptionDisplayLang>(() => {
    try {
      const stored = localStorage.getItem('toolker_yt_caption_lang');
      return (stored === 'fr' || stored === 'en' || stored === 'orig') ? stored : 'orig';
    } catch (e) {
      return 'orig';
    }
  });
  const [captionTranslations, setCaptionTranslations] = useState<{
    fr?: Record<string, string>;
    en?: Record<string, string>;
  }>({});
  const [isTranslatingCaption, setIsTranslatingCaption] = useState<boolean>(false);
  const [translatingTargetLang, setTranslatingTargetLang] = useState<CaptionDisplayLang | null>(null);
  const captionTranslateReqRef = useRef<number>(0);
  
  const [isLibraryOpen, setIsLibraryOpen] = useState<boolean>(currentClip === null);
  const [isAutoHealingSubtitles, setIsAutoHealingSubtitles] = useState<boolean>(false);
  const [subtitlesError, setSubtitlesError] = useState<string | null>(null);
  const hasExtensionRef = useRef<boolean>(false);
  const extensionVersionRef = useRef<string | null>(null);
  const lastBookmarkletImportRef = useRef<string>('');

  // Track Companion Extension readiness for Studio auto-heal
  useEffect(() => {
    const handleExtMsg = (e: MessageEvent) => {
      if (e.source === window && e.data?.type === 'TOOLKER_EXTENSION_READY') {
        hasExtensionRef.current = true;
        if (e.data.version) extensionVersionRef.current = e.data.version;
      }
    };
    window.addEventListener('message', handleExtMsg);
    window.postMessage({ type: 'TOOLKER_EXTENSION_PING' }, '*');
    return () => window.removeEventListener('message', handleExtMsg);
  }, []);

  // Listen for 1-Click Bookmarklet Ingestion (via window.name or window postMessage handshake)
  useEffect(() => {
    const processPayload = (payloadStr: string, sourceWin?: Window | null) => {
      try {
        const data = JSON.parse(payloadStr);
        if (!data || !data.v) return;

        // Send ACK immediately so bookmarklet stops retrying
        if (sourceWin && typeof sourceWin.postMessage === 'function') {
          try {
            sourceWin.postMessage({ type: 'TOOLKER_IMPORT_ACK', videoId: data.v }, '*');
          } catch (_) {}
        }

        const dedupKey = `${data.v}:${payloadStr.length}`;
        if (lastBookmarkletImportRef.current === dedupKey) return;
        lastBookmarkletImportRef.current = dedupKey;

        const rawSubs = data.xml
          ? parseTranscriptXml(data.xml)
          : Array.isArray(data.subtitles)
          ? data.subtitles
          : [];
        const cleanSubs = reconstructSubtitlesSemantically(rawSubs);

        const importedClip: ShadowingClip = {
          id: `imported-${Date.now()}`,
          title: data.title || `YouTube Clip (${data.v})`,
          youtubeId: data.v,
          thumbnail: `https://img.youtube.com/vi/${data.v}/hqdefault.jpg`,
          category: 'BOOKMARKLET IMPORT',
          subtitles: cleanSubs
        };

        setCurrentClip(importedClip);
        setCurrentTime(0);
        setIsLibraryOpen(false);

        if (cleanSubs.length > 0) {
          showToast(`⭐ 100% Subtitles Imported from YouTube (${cleanSubs.length} sentences)`);
          try {
            const storedClips = localStorage.getItem('toolker_custom_clips');
            const list = storedClips ? JSON.parse(storedClips) : [];
            const updated = [importedClip, ...list.filter((c: any) => c.youtubeId !== data.v)];
            localStorage.setItem('toolker_custom_clips', JSON.stringify(updated));
          } catch (_) {}
          seedEdgeCache(data.v, importedClip.title, cleanSubs, data.lang);
        } else {
          showToast('⚠️ Bookmarklet found empty captions — running auto-sync & AI fallback...');
        }
      } catch (err) {
        console.warn('Failed to process bookmarklet payload:', err);
      }
    };

    // Check window.name on initial load
    try {
      if (typeof window !== 'undefined' && window.name && window.name.startsWith('TOOLKER_DATA:')) {
        const raw = window.name.replace('TOOLKER_DATA:', '');
        window.name = ''; // Clear immediately
        const jsonStr = decodeURIComponent(escape(atob(raw)));
        processPayload(jsonStr);
      }
    } catch (_) {}

    // Listen for cross-window message
    const handleMessage = (e: MessageEvent) => {
      if (e.data && e.data.type === 'TOOLKER_IMPORT_XML' && e.data.payload) {
        processPayload(e.data.payload, e.source as Window | null);
      }
    };
    window.addEventListener('message', handleMessage);

    // Signal opener if launched by bookmarklet
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: 'TOOLKER_READY_FOR_IMPORT' }, '*');
      }
    } catch (_) {}

    return () => window.removeEventListener('message', handleMessage);
  }, []);


  // Auto-heal subtitles if currentClip has empty or missing subtitles
  useEffect(() => {
    if (!currentClip || !currentClip.youtubeId) return;

    if (currentClip.subtitles && currentClip.subtitles.length > 0) {
      setIsAutoHealingSubtitles(false);
      setSubtitlesError(null);
      return;
    }

    let isMounted = true;
    const controller = new AbortController();
    const ytId = currentClip.youtubeId;
    const clipTitle = currentClip.title || '';

    setIsAutoHealingSubtitles(true);
    setSubtitlesError(null);

    const applySubtitles = (subs: SubtitleLine[]) => {
      if (!isMounted || !subs || subs.length === 0) return;
      const cleanSubs = reconstructSubtitlesSemantically(subs);
      if (cleanSubs.length === 0) return;
      setCurrentClip(prev => {
        if (!prev || prev.youtubeId !== ytId) return prev;
        const updated = { ...prev, subtitles: cleanSubs };
        try {
          const stored = localStorage.getItem('toolker_last_session');
          if (stored) {
            const parsed = JSON.parse(stored);
            localStorage.setItem('toolker_last_session', JSON.stringify({ ...parsed, clip: updated }));
          }
          const storedClips = localStorage.getItem('toolker_custom_clips');
          if (storedClips) {
            const parsedList = JSON.parse(storedClips);
            const updatedList = parsedList.map((c: any) => c.youtubeId === ytId ? { ...c, subtitles: cleanSubs } : c);
            localStorage.setItem('toolker_custom_clips', JSON.stringify(updatedList));
          }
        } catch (_) {}
        return updated;
      });
      setIsAutoHealingSubtitles(false);
      setSubtitlesError(null);
      showToast(`✓ Subtitles Loaded (${cleanSubs.length} cues)`);
    };

    const runExtraction = async () => {
      const result = await fetchSubtitlesWithDiagnostics({
        videoId: ytId,
        title: clipTitle,
        hasExtension: hasExtensionRef.current,
        extensionVersion: extensionVersionRef.current,
        pollMaxAttempts: 60,
        pollIntervalMs: 2000,
        enableLocalDaemon: true,
        enableGeminiFallback: true,
        signal: controller.signal
      });

      if (!isMounted || controller.signal.aborted) return;

      if (result.subtitles && result.subtitles.length > 0) {
        applySubtitles(result.subtitles);
      } else {
        setIsAutoHealingSubtitles(false);
        setSubtitlesError(result.error || 'No subtitles could be extracted for this video.');
      }
    };

    runExtraction();

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [currentClip?.youtubeId, currentClip?.subtitles?.length]);

  const playerRef = useRef<YouTubePlayerRef | null>(null);
  const lastSavedTimeRef = useRef<number>(0);
  // Unified single source of truth for all playback, auto-pause checks, navigation, and UI
  const cleanSubtitles = useMemo<SubtitleLine[]>(() => {
    return reconstructSubtitlesSemantically(currentClip?.subtitles || []);
  }, [currentClip?.subtitles, currentClip?.id]);

  const [activeSentenceIndex, setActiveSentenceIndex] = useState<number>(0);
  const isWaitingForNextLineRef = useRef<boolean>(false);
  const lastActiveLineRef = useRef<SubtitleLine | null>(null);
  const isAtLineEndRef = useRef<SubtitleLine | null>(null);
  const lastPausedLineIdRef = useRef<string | null>(null);
  const justCompletedLineRef = useRef<SubtitleLine | null>(null);
  const isRemoteUpdateRef = useRef<boolean>(false);
  const isRemotePlayPauseRef = useRef<boolean>(false);
  const suppressOutboundUntilRef = useRef<number>(0);
  const isFirstPlaybackSyncRef = useRef<boolean>(true);
  const [showMembersDropdown, setShowMembersDropdown] = useState(false);
  const membersDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showMembersDropdown) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (membersDropdownRef.current && !membersDropdownRef.current.contains(e.target as Node)) {
        setShowMembersDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showMembersDropdown]);

  const { 
    peerId, 
    roomId, 
    isConnected, 
    isHost,
    createRoom, 
    syncClip, 
    syncAudio,
    syncPlayback,
    broadcastAction, 
    lastAction, 
    syncedClip,
    syncedPlayback,
    roomMembers,
    activeUserCount,
    partnerRecording,
    partnerAudioStatus,
    syncRecordingState,
    syncAudioPlayStatus
  } = useRoom();

  const findSentenceIndexByTime = (time: number, subs: SubtitleLine[]): number => {
    if (!subs || subs.length === 0) return 0;
    const idx = subs.findIndex((line, i) => {
      const nextLine = subs[i + 1];
      const thresholdEnd = nextLine ? nextLine.start : (line.end + 1.2);
      return time >= line.start - 0.15 && time < thresholdEnd;
    });
    if (idx !== -1) return idx;
    if (time <= subs[0].start) return 0;
    for (let i = subs.length - 1; i >= 0; i--) {
      if (time >= subs[i].start) return i;
    }
    return 0;
  };

  const handleTimelineSeek = (t: number) => {
    const targetIdx = findSentenceIndexByTime(t, cleanSubtitles);
    setActiveSentenceIndex(targetIdx);
    isAtLineEndRef.current = null;
    lastPausedLineIdRef.current = null;
    isWaitingForNextLineRef.current = false;
    
    if (cleanSubtitles[targetIdx]) {
      lastActiveLineRef.current = cleanSubtitles[targetIdx];
    }
    
    playerRef.current?.seekTo(t);
    setCurrentTime(t);
    
    if (isConnected) {
      broadcastAction({
        type: 'SEEK',
        payload: { 
          time: t,
          lineIndex: targetIdx,
          lineId: cleanSubtitles[targetIdx]?.id
        }
      });
      syncPlayback({ 
        time: t, 
        isPlaying,
        activeLineIndex: targetIdx,
        activeLineId: cleanSubtitles[targetIdx]?.id
      });
    }
    showToast(`📍 JUMPED TO SENTENCE ${targetIdx + 1}`);
  };

  // Synchronize clip from room partner (via Firebase & PeerJS)
  useEffect(() => {
    if (syncedClip && syncedClip.youtubeId) {
      setCurrentClip(prev => {
        if (prev?.id === syncedClip.id && prev?.youtubeId === syncedClip.youtubeId) return prev;
        return {
          ...syncedClip,
          subtitles: reconstructSubtitlesSemantically(syncedClip.subtitles || [])
        };
      });
      showToast(`🎬 SYNCED VIDEO: ${syncedClip.title || 'Clip Loaded'}`);
    }
  }, [syncedClip]);

  // Host seeds initial clip to room; guest also seeds if room has no clip yet
  useEffect(() => {
    if (roomId && currentClip && isConnected && (isHost || !syncedClip)) {
      syncClip(currentClip);
    }
  }, [isHost, roomId, isConnected]);

  // Authoritative Living Room State Synchronizer (Instant Catch-up for late joiners or room updates)
  useEffect(() => {
    if (!syncedPlayback || !currentClip?.subtitles) return;

    // Prevent auto-play on initial load/join: Pause the room instead so user must click play
    if (isFirstPlaybackSyncRef.current) {
      isFirstPlaybackSyncRef.current = false;
      if (syncedPlayback.isPlaying) {
        playerRef.current?.pause();
        setIsPlaying(false);
        syncPlayback({ isPlaying: false, time: syncedPlayback.time || 0 });
        showToast("👤 JOINED ROOM // PLAYBACK PAUSED (CLICK PLAY TO START)", 4000);
        return;
      }
    }

    // 1. Synchronize Room Parameter: Line-by-Line Mode
    if (typeof syncedPlayback.lineByLine === 'boolean' && syncedPlayback.lineByLine !== lineByLine) {
      setLineByLine(syncedPlayback.lineByLine);
      try { localStorage.setItem('toolker_yt_line_by_line', String(syncedPlayback.lineByLine)); } catch (_) {}
      showToast(syncedPlayback.lineByLine ? "🤝 LINE-BY-LINE: ON (SYNCED)" : "🤝 CONTINUOUS MODE (SYNCED)");
    }

    // 2. Synchronize Room Parameter: Tempo / Playback Rate
    if (typeof syncedPlayback.playbackRate === 'number') {
      const mode = syncedPlayback.playbackRate < 0.9 ? 'slow' : 'normal';
      if (playbackMode !== mode) {
        setPlaybackMode(mode);
        playerRef.current?.setPlaybackRate(syncedPlayback.playbackRate);
        showToast(`🤝 TEMPO: ${syncedPlayback.playbackRate}× (SYNCED)`);
      }
    }

    // 3. Synchronize Room Parameter: Dictation Mode
    if (typeof syncedPlayback.isDictationMode === 'boolean' && syncedPlayback.isDictationMode !== isDictationMode) {
      setIsDictationMode(syncedPlayback.isDictationMode);
      try { localStorage.setItem('toolker_yt_dictation_mode', String(syncedPlayback.isDictationMode)); } catch (_) {}
    }

    // 4. Synchronize Active Caption
    if (syncedPlayback.activeLineId) {
      const matchingIdx = cleanSubtitles.findIndex(l => l.id === syncedPlayback.activeLineId);
      if (matchingIdx !== -1) {
        setActiveSentenceIndex(matchingIdx);
        lastActiveLineRef.current = cleanSubtitles[matchingIdx];
      }
    }

    // 5. Living Clock Calculation & Continuous Seek Alignment
    const authoritativeTime = calculateAuthoritativeTime(syncedPlayback);
    const localTime = playerRef.current?.getCurrentTime() ?? currentTime;
    const drift = Math.abs(localTime - authoritativeTime);
    const deadbandThreshold = syncedPlayback.isPlaying ? 1.5 : 0.4;

    if (drift > deadbandThreshold) {
      isRemoteUpdateRef.current = true;
      suppressOutboundUntilRef.current = Date.now() + 2500;
      playerRef.current?.seekTo(authoritativeTime);
      setCurrentTime(authoritativeTime);
      const targetIdx = findSentenceIndexByTime(authoritativeTime, cleanSubtitles);
      setActiveSentenceIndex(targetIdx);
      if (cleanSubtitles[targetIdx]) {
        lastActiveLineRef.current = cleanSubtitles[targetIdx];
      }
    }

    // 6. Synchronize Play / Pause State
    if (syncedPlayback.isPlaying && !isPlaying) {
      isRemoteUpdateRef.current = true;
      suppressOutboundUntilRef.current = Date.now() + 2500;
      playerRef.current?.play();
    } else if (!syncedPlayback.isPlaying && isPlaying) {
      isRemoteUpdateRef.current = true;
      suppressOutboundUntilRef.current = Date.now() + 2500;
      playerRef.current?.pause();
    }
  }, [syncedPlayback, currentClip?.id]);

  // Hold-to-record Shadow state
  const [isRecordingShadow, setIsRecordingShadow] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [latestLocalAudio, setLatestLocalAudio] = useState<string | null>(null);
  const [latestPartnerAudio, setLatestPartnerAudio] = useState<string | null>(null);
  const [isPlayingPartnerAudio, setIsPlayingPartnerAudio] = useState(false);
  const [isPlayingLocalAudio, setIsPlayingLocalAudio] = useState(false);
  const [hasUnreadPartnerAudio, setHasUnreadPartnerAudio] = useState(false);

  // Multi-user Recording & Listening UX Enhancements (Derived reactively from RoomContext)
  const isPartnerRecording = !!partnerRecording?.isRecording;
  const isPartnerListeningToMyAudio = !!partnerAudioStatus?.isPlaying;

  // Track playback start time and duration without forcing 60-120fps root re-renders
  const [localPlaybackStartTime, setLocalPlaybackStartTime] = useState<number>(0);
  const [localPlaybackDuration, setLocalPlaybackDuration] = useState<number>(3.0);
  const latestAudioDurationRef = useRef<number>(3.0);
  const recordStartTimeRef = useRef<number>(0);

  // Track if partner has ever interacted in this session to eliminate button disappearing gap
  const [hasPartnerInteracted, setHasPartnerInteracted] = useState(false);
  useEffect(() => {
    if (latestPartnerAudio || isPartnerRecording || isPartnerListeningToMyAudio) {
      setHasPartnerInteracted(true);
    }
  }, [latestPartnerAudio, isPartnerRecording, isPartnerListeningToMyAudio]);

  // Universal Video Play Interlock: Video cannot play if ANYONE is recording
  const isVideoPlayLocked = isRecordingShadow || isPartnerRecording;

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const recordedMimeTypeRef = useRef<string>('audio/webm');
  const recordTimerRef = useRef<number | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);

  const showToast = (msg: string, duration = 3000) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToastMessage(msg);
    toastTimeoutRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, duration);
  };

  // Toast notifications for partner recording state transitions
  const prevPartnerRecordingRef = useRef(false);
  useEffect(() => {
    if (isPartnerRecording !== prevPartnerRecordingRef.current) {
      prevPartnerRecordingRef.current = isPartnerRecording;
      if (isPartnerRecording) {
        playerRef.current?.pause();
        setIsPlaying(false);
        showToast("🎙️ PARTNER IS RECORDING // VIDEO LOCKED", 3500);
      } else {
        showToast("✓ PARTNER FINISHED RECORDING", 2500);
      }
    }
  }, [isPartnerRecording]);

  // Toast notifications for partner listening state transitions
  const prevPartnerListeningRef = useRef(false);
  useEffect(() => {
    if (isPartnerListeningToMyAudio !== prevPartnerListeningRef.current) {
      prevPartnerListeningRef.current = isPartnerListeningToMyAudio;
      if (isPartnerListeningToMyAudio) {
        showToast("🎧 PARTNER IS LISTENING TO YOUR RECORDING", 3000);
      }
    }
  }, [isPartnerListeningToMyAudio]);

  // Listen to remote actions (AUDIO_SYNC, SYNC_CAPTION, PLAY, PAUSE, SEEK, PLAYHEAD_PULSE, etc.)
  useEffect(() => {
    if (!lastAction) return;

    if (lastAction.type === 'AUDIO_SYNC' && lastAction.payload) {
      const remoteAudio = typeof lastAction.payload === 'string'
        ? lastAction.payload
        : (lastAction.payload.audioBase64 || lastAction.payload.audio);
      const incomingDuration = (typeof lastAction.payload === 'object' && lastAction.payload?.duration)
        ? lastAction.payload.duration
        : undefined;

      if (remoteAudio) {
        // If this exact audio is already playing right now, do not interrupt and restart it
        if (isPlayingPartnerAudio && latestPartnerAudio === remoteAudio) {
          return;
        }

        setLatestPartnerAudio(remoteAudio);
        if (incomingDuration) {
          latestAudioDurationRef.current = incomingDuration;
        }
        // Requirement 1 & 3: Partner audio plays immediately when received, updating circled timeline
        stopAllAudio();
        setIsPlayingLocalAudio(false);
        setIsPlayingPartnerAudio(true);
        setHasUnreadPartnerAudio(false);
        // Pause video to ensure clean listening
        playerRef.current?.pause();
        setIsPlaying(false);
        showToast("🎙️ PARTNER RECORDING RECEIVED // PLAYING NOW...", 4500);

        const startTime = Date.now();
        const expectedDur = incomingDuration || latestAudioDurationRef.current || 3.0;
        setLocalPlaybackStartTime(startTime);
        setLocalPlaybackDuration(expectedDur);

        if (isConnected) {
          syncAudioPlayStatus(true, 0, expectedDur, startTime);
        }

        playStandardAudioWithProgress(
          remoteAudio,
          undefined, // No per-frame React re-render needed; PartnerProgressRing animates directly on SVG ref
          () => {
            setIsPlayingPartnerAudio(false);
            if (isConnected) {
              syncAudioPlayStatus(false, 0);
            }
          },
          expectedDur,
          (actualStart, actualDur) => {
            setLocalPlaybackStartTime(actualStart);
            setLocalPlaybackDuration(actualDur);
            if (isConnected) {
              syncAudioPlayStatus(true, 0, actualDur, actualStart);
            }
          }
        );
      }
    } else if (lastAction.type === 'PARTNER_RECORDING_STATE') {
      // Reactive state handled via partnerRecording in RoomContext
    } else if (lastAction.type === 'AUDIO_PLAY_STATUS') {
      // Reactive state handled via partnerAudioStatus in RoomContext
    } else if (lastAction.type === 'USER_JOINED') {
      playerRef.current?.pause();
      setIsPlaying(false);
      const joinedName = lastAction.payload?.userName || 'A new partner';
      showToast(`👤 ${joinedName.toUpperCase()} JOINED // PLAYBACK PAUSED`, 5000);
    } else if (lastAction.type === 'SYNC_CAPTION' && lastAction.payload) {
      const { lineId, start, autoPlay } = lastAction.payload;
      if (typeof start === 'number') {
        isAtLineEndRef.current = null;
        lastPausedLineIdRef.current = null;
        isWaitingForNextLineRef.current = false;
        if (lineId && cleanSubtitles.length) {
          const targetIdx = cleanSubtitles.findIndex(l => l.id === lineId);
          if (targetIdx !== -1) {
            setActiveSentenceIndex(targetIdx);
            lastActiveLineRef.current = cleanSubtitles[targetIdx];
          }
        }
        setCurrentTime(start);
        playerRef.current?.seekTo(start);
        if (autoPlay) {
          playerRef.current?.play();
        }
        showToast("📍 PARTNER JUMPED TO CAPTION");
      }
    } else if (lastAction.type === 'TOGGLE_LINE_BY_LINE' && lastAction.payload) {
      const enabled = !!lastAction.payload.enabled;
      setLineByLine(enabled);
      try { localStorage.setItem('toolker_yt_line_by_line', String(enabled)); } catch (e) {}
      showToast(enabled ? "🤝 LINE-BY-LINE: ON (SYNCED)" : "🤝 LINE-BY-LINE: OFF (SYNCED)");
    } else if (lastAction.type === 'SET_TEMPO' && lastAction.payload) {
      const mode = lastAction.payload.mode === 'slow' ? 'slow' : 'normal';
      const rate = lastAction.payload.rate || (mode === 'slow' ? 0.75 : 1);
      setPlaybackMode(mode);
      playerRef.current?.setPlaybackRate(rate);
      showToast(`🤝 TEMPO: ${rate}× (SYNCED)`);
    } else if (lastAction.type === 'TOGGLE_DICTATION' && lastAction.payload) {
      const enabled = !!lastAction.payload.enabled;
      setIsDictationMode(enabled);
      try { localStorage.setItem('toolker_yt_dictation_mode', String(enabled)); } catch (e) {}
      showToast(enabled ? "🤝 DICTATION: ON (SYNCED)" : "🤝 DICTATION: OFF (SYNCED)");
    } else if (lastAction.type === 'SYNC_CAPTION_LANG' && lastAction.payload?.lang) {
      handleSelectCaptionLang(lastAction.payload.lang, true);
    } else if (lastAction.type === 'LINE_BOUNDARY_PAUSE' && lastAction.payload) {
      // If we are actively playing in line-by-line/dictation mode, let our own local boundary pause finish the caption cleanly
      if (isPlaying && (lineByLine || isDictationMode)) {
        return;
      }
      playerRef.current?.pause();
      isWaitingForNextLineRef.current = true;
      if (typeof lastAction.payload.time === 'number' && Math.abs(currentTime - lastAction.payload.time) > 1.0) {
        playerRef.current?.seekTo(lastAction.payload.time);
        setCurrentTime(lastAction.payload.time);
      }
      if (lastAction.payload.lineId && cleanSubtitles.length) {
        const lineIdx = cleanSubtitles.findIndex(l => l.id === lastAction.payload.lineId);
        if (lineIdx !== -1) {
          setActiveSentenceIndex(lineIdx);
          const line = cleanSubtitles[lineIdx];
          isAtLineEndRef.current = line;
          lastActiveLineRef.current = line;
          justCompletedLineRef.current = line;
          lastPausedLineIdRef.current = line.id;
        }
      }
      showToast("⏸️ READY FOR NEXT LINE // SPACE: REPLAY | ->: NEXT");
    } else if (lastAction.type === 'PLAY') {
      if (isVideoPlayLocked) {
        return; // Ignore remote play command while recording is locked
      }
      isRemotePlayPauseRef.current = true;
      setTimeout(() => { isRemotePlayPauseRef.current = false; }, 600);
      const remoteTime = lastAction.payload?.time;
      const targetTime = typeof remoteTime === 'number' ? remoteTime : undefined;
      
      if (typeof targetTime === 'number' && Math.abs(currentTime - targetTime) > 1.0) {
        playerRef.current?.seekTo(targetTime);
        setCurrentTime(targetTime);
      }
      playerRef.current?.play();
    } else if (lastAction.type === 'PAUSE') {
      isRemotePlayPauseRef.current = true;
      setTimeout(() => { isRemotePlayPauseRef.current = false; }, 600);
      playerRef.current?.pause();
      if (typeof lastAction.payload?.time === 'number' && Math.abs(currentTime - lastAction.payload.time) > 1.0) {
        playerRef.current?.seekTo(lastAction.payload.time);
        setCurrentTime(lastAction.payload.time);
      }
    } else if (lastAction.type === 'SEEK') {
      if (typeof lastAction.payload?.time === 'number') {
        const seekTime = lastAction.payload.time;
        isAtLineEndRef.current = null;
        lastPausedLineIdRef.current = null;
        isWaitingForNextLineRef.current = false;
        playerRef.current?.seekTo(seekTime);
        setCurrentTime(seekTime);
        const targetIdx = typeof lastAction.payload?.lineIndex === 'number'
          ? lastAction.payload.lineIndex
          : findSentenceIndexByTime(seekTime, cleanSubtitles);
        setActiveSentenceIndex(targetIdx);
        if (cleanSubtitles[targetIdx]) {
          lastActiveLineRef.current = cleanSubtitles[targetIdx];
        }
        showToast(`📍 PARTNER SEEKED TO SENTENCE ${targetIdx + 1}`);
      }
    } else if (lastAction.type === 'PLAYHEAD_PULSE') {
      if (isPlaying && typeof lastAction.payload?.time === 'number') {
        const remoteTime = lastAction.payload.time;
        const remoteTimestamp = lastAction.payload.timestamp || Date.now();
        const lag = Math.max(0, (Date.now() - remoteTimestamp) / 1000);
        const expected = remoteTime + lag;
        if (Math.abs(currentTime - expected) > 2.0) {
          playerRef.current?.seekTo(expected);
          setCurrentTime(expected);
        }
      }
    }
  }, [lastAction, isVideoPlayLocked]);

  const currentTimeRef = useRef(currentTime);
  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  // Periodic heartbeat pulse to keep room participants strictly synchronized during playback
  useEffect(() => {
    if (!isConnected || !isPlaying) return;
    const interval = setInterval(() => {
      const nowTime = playerRef.current?.getCurrentTime() ?? currentTimeRef.current;
      broadcastAction({
        type: 'PLAYHEAD_PULSE',
        payload: { time: nowTime, timestamp: Date.now() }
      });
    }, 2800);
    return () => clearInterval(interval);
  }, [isConnected, isPlaying]);

  // Global Keyboard Shortcuts (-> next caption, <- prev caption, Space play/replay)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if user is typing in an input, textarea, or contentEditable
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNextLine();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handlePrevLine();
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        if (isVideoPlayLocked) {
          showToast(isPartnerRecording ? "⚠️ PARTNER IS RECORDING // VIDEO LOCKED" : "⚠️ RECORDING IN PROGRESS // VIDEO LOCKED");
          return;
        }
        handleTogglePlay();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentClip, currentTime, lineByLine, isDictationMode, isPlaying, isConnected, isVideoPlayLocked, isPartnerRecording]);

  const handleTogglePlayLocalAudio = () => {
    if (!latestLocalAudio) return;
    if (isPlayingLocalAudio) {
      stopAllAudio();
      setIsPlayingLocalAudio(false);
    } else {
      if (isPlayingPartnerAudio) {
        stopAllAudio();
        setIsPlayingPartnerAudio(false);
      }
      setIsPlayingLocalAudio(true);
      playStandardAudio(latestLocalAudio, () => {
        setIsPlayingLocalAudio(false);
      });
    }
  };

  const handleTogglePlayPartnerAudio = () => {
    const audioToPlay = latestPartnerAudio || latestLocalAudio;
    if (!audioToPlay) return;
    setHasUnreadPartnerAudio(false); // Disappears immediately when played!
    if (isPlayingPartnerAudio) {
      stopAllAudio();
      setIsPlayingPartnerAudio(false);
      if (isConnected) {
        syncAudioPlayStatus(false, 0);
      }
    } else {
      if (isPlayingLocalAudio) {
        stopAllAudio();
        setIsPlayingLocalAudio(false);
      }
      setIsPlayingPartnerAudio(true);
      playerRef.current?.pause();
      setIsPlaying(false);

      const startTime = Date.now();
      const expectedDur = latestAudioDurationRef.current || 3.0;
      setLocalPlaybackStartTime(startTime);
      setLocalPlaybackDuration(expectedDur);

      if (isConnected) {
        syncAudioPlayStatus(true, 0, expectedDur, startTime);
      }

      playStandardAudioWithProgress(
        audioToPlay,
        undefined, // Direct SVG DOM animation via PartnerProgressRing without React overhead
        () => {
          setIsPlayingPartnerAudio(false);
          if (isConnected) {
            syncAudioPlayStatus(false, 0);
          }
        },
        expectedDur,
        (actualStart, actualDur) => {
          setLocalPlaybackStartTime(actualStart);
          setLocalPlaybackDuration(actualDur);
          if (isConnected) {
            syncAudioPlayStatus(true, 0, actualDur, actualStart);
          }
        }
      );
    }
  };

  // Clean up media streams and timers
  useEffect(() => {
    return () => {
      stopAllAudio();
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }
    };
  }, []);


  // Persist session to local storage (throttled to 2 seconds for performance)
  useEffect(() => {
    const now = Date.now();
    if (now - lastSavedTimeRef.current > 2000) {
      try {
        localStorage.setItem('toolker_last_session', JSON.stringify({
          clip: currentClip,
          currentTime: currentTime
        }));
        lastSavedTimeRef.current = now;
      } catch (e) {}
    }
  }, [currentClip, currentTime]);

  // Sync activeSentenceIndex with currentTime in Continuous mode
  useEffect(() => {
    if (lineByLine || isDictationMode || !isPlaying || !cleanSubtitles.length) return;
    if (isWaitingForNextLineRef.current || isAtLineEndRef.current) return;
    const idx = cleanSubtitles.findIndex((l, i) => {
      const next = cleanSubtitles[i + 1];
      const endThreshold = next ? next.start : l.end;
      return currentTime >= l.start - 0.1 && currentTime < endThreshold;
    });
    if (idx !== -1 && idx !== activeSentenceIndex) {
      setActiveSentenceIndex(idx);
    }
  }, [currentTime, isPlaying, lineByLine, isDictationMode, cleanSubtitles, activeSentenceIndex]);

  // Line-by-Line auto-pause logic (strictly pauses at the end of the active sentence)
  useEffect(() => {
    if (!isPlaying || !cleanSubtitles.length || (!lineByLine && !isDictationMode)) return;

    const targetSentence = cleanSubtitles[activeSentenceIndex];
    if (!targetSentence) return;

    // Reset paused latch if user seeks/rewinds before the sentence end
    if (currentTime < targetSentence.end - 0.2) {
      if (lastPausedLineIdRef.current === targetSentence.id) {
        lastPausedLineIdRef.current = null;
      }
      if (isAtLineEndRef.current?.id === targetSentence.id) {
        isAtLineEndRef.current = null;
      }
    }

    const nextStart = cleanSubtitles[activeSentenceIndex + 1]?.start;
    let effectiveEnd = nextStart !== undefined ? nextStart - 0.05 : targetSentence.end + 0.25;
    if (duration > 0) effectiveEnd = Math.min(effectiveEnd, duration - 0.05);

    // Strict boundary pause at target sentence end
    if (currentTime >= effectiveEnd && lastPausedLineIdRef.current !== targetSentence.id) {
      lastPausedLineIdRef.current = targetSentence.id;
      isAtLineEndRef.current = targetSentence;
      justCompletedLineRef.current = targetSentence;
      isWaitingForNextLineRef.current = true;
      playerRef.current?.pause();

      if (isConnected) {
        broadcastAction({
          type: 'LINE_BOUNDARY_PAUSE',
          payload: {
            lineId: targetSentence.id,
            time: currentTime
          }
        });
        syncPlayback({
          activeLineId: targetSentence.id,
          time: currentTime,
          isPlaying: false
        });
      }
      showToast(`⏸️ SENTENCE ${activeSentenceIndex + 1} COMPLETE // SPACE: REPLAY | ->: NEXT`);
    }
  }, [currentTime, isPlaying, lineByLine, isDictationMode, cleanSubtitles, activeSentenceIndex, isConnected, duration]);

  const handleToggleLineByLine = () => {
    const next = !lineByLine;
    setLineByLine(next);
    try { localStorage.setItem('toolker_yt_line_by_line', String(next)); } catch (e) {}
    showToast(next ? "🔁 LINE-BY-LINE MODE: ON" : "CONTINUOUS PLAYBACK MODE");

    if (isConnected) {
      broadcastAction({
        type: 'TOGGLE_LINE_BY_LINE',
        payload: {
          enabled: next,
          timestamp: Date.now()
        }
      });
      syncPlayback({ lineByLine: next });
    }
  };

  const handleToggleDictationMode = () => {
    const next = !isDictationMode;
    setIsDictationMode(next);
    try { localStorage.setItem('toolker_yt_dictation_mode', String(next)); } catch (e) {}
    showToast(next ? "⌨️ DICTATION TYPING MODE ON" : "KARAOKE SUBTITLE MODE");

    if (isConnected) {
      broadcastAction({
        type: 'TOGGLE_DICTATION',
        payload: {
          enabled: next,
          timestamp: Date.now()
        }
      });
      syncPlayback({ isDictationMode: next });
    }
  };

  const handleToggleMaskMode = () => {
    const next: 'asterisks' | 'blur' = maskMode === 'asterisks' ? 'blur' : 'asterisks';
    setMaskMode(next);
    try { localStorage.setItem('toolker_yt_mask_mode', next); } catch (e) {}
    showToast(next === 'asterisks' ? "STYLE: * ASTERISKS" : "STYLE: ░ BLUR TEXT");
  };

  const handleToggleTranslation = () => {
    const next = !showTranslation;
    setShowTranslation(next);
    try { localStorage.setItem('toolker_yt_show_translation', String(next)); } catch (e) {}
    showToast(next ? "🇫🇷 TRADUCTION VISIBLE" : "TRADUCTION MASQUÉE");
  };

  useEffect(() => {
    captionTranslateReqRef.current += 1;
    setCaptionTranslations({});
    setIsTranslatingCaption(false);
    setTranslatingTargetLang(null);
  }, [currentClip?.youtubeId]);

  const handleSelectCaptionLang = async (lang: CaptionDisplayLang, isRemote: boolean = false) => {
    if (!isRemote && isConnected) {
      broadcastAction({ type: 'SYNC_CAPTION_LANG', payload: { lang } });
    }
    if (lang === 'orig') {
      setCaptionLang('orig');
      try { localStorage.setItem('toolker_yt_caption_lang', 'orig'); } catch (e) {}
      showToast(isRemote ? '🤝 CAPTION: ORIG (SYNCED)' : '🎙️ ORIGINAL CAPTIONS');
      return;
    }

    if (!currentClip || cleanSubtitles.length === 0) {
      showToast('⚠️ Wait for subtitles to load first');
      return;
    }

    const hasFr = captionTranslations.fr && cleanSubtitles.every(c => Boolean(captionTranslations.fr![c.id]));
    const hasEn = captionTranslations.en && cleanSubtitles.every(c => Boolean(captionTranslations.en![c.id]));
    if (hasFr && hasEn) {
      setCaptionLang(lang);
      try { localStorage.setItem('toolker_yt_caption_lang', lang); } catch (e) {}
      showToast('🇫🇷/🇬🇧 BILINGUAL FR/EN CAPTIONS');
      return;
    }

    const reqId = ++captionTranslateReqRef.current;
    setIsTranslatingCaption(true);
    setTranslatingTargetLang(lang);
    try {
      const [frMap, enMap] = await Promise.all([
        hasFr ? Promise.resolve(captionTranslations.fr!) : fetchCueTranslations(currentClip.youtubeId, 'fr', cleanSubtitles),
        hasEn ? Promise.resolve(captionTranslations.en!) : fetchCueTranslations(currentClip.youtubeId, 'en', cleanSubtitles)
      ]);
      if (captionTranslateReqRef.current !== reqId) return;
      setCaptionTranslations(prev => ({ ...prev, fr: frMap, en: enMap }));
      setCaptionLang(lang);
      try { localStorage.setItem('toolker_yt_caption_lang', lang); } catch (e) {}
      showToast('🇫🇷/🇬🇧 BILINGUAL FR/EN CAPTIONS READY');
    } catch (err: any) {
      if (captionTranslateReqRef.current !== reqId) return;
      console.warn('[Caption Switcher] Translation failed:', err);
      showToast('⚠️ Translation unavailable right now — staying on Original');
    } finally {
      if (captionTranslateReqRef.current === reqId) {
        setIsTranslatingCaption(false);
        setTranslatingTargetLang(null);
      }
    }
  };

  useEffect(() => {
    if (captionLang === 'orig' || !currentClip || cleanSubtitles.length === 0) return;
    const existing = captionTranslations[captionLang];
    if (existing && cleanSubtitles.every(c => Boolean(existing[c.id]))) return;
    handleSelectCaptionLang(captionLang);
  }, [currentClip?.youtubeId, cleanSubtitles.length]);

  const handleReplayActiveLine = () => {
    if (!currentClip?.subtitles) return;
    const subs = currentClip.subtitles;
    const active = subs.find(l => currentTime >= l.start - 0.15 && currentTime <= l.end + 0.6)
      || subs.find(l => l.start > currentTime)
      || subs[0];
    if (active) {
      playerRef.current?.seekTo(active.start);
      playerRef.current?.play();
      showToast("↺ REPLAYING SENTENCE");
    }
  };

  const handleLineCompleted = (completedLine: SubtitleLine) => {
    showToast("🎉 CORRECT! SENTENCE COMPLETED", 2000);
    setTimeout(() => {
      if (!currentClip?.subtitles) return;
      const subs = currentClip.subtitles;
      const currentIdx = subs.findIndex(l => l.id === completedLine.id);
      if (currentIdx !== -1 && currentIdx < subs.length - 1) {
        handleSelectLine(subs[currentIdx + 1]);
      } else {
        showToast("🏆 ALL CLIP DIALOGUE COMPLETED!", 3500);
      }
    }, 1100);
  };

  // Play / Pause toggle with Line-by-Line replay dedication
  const handleTogglePlay = () => {
    if (isVideoPlayLocked) {
      showToast(isPartnerRecording ? "⚠️ PARTNER IS RECORDING // VIDEO LOCKED" : "⚠️ RECORDING IN PROGRESS // VIDEO LOCKED");
      return;
    }
    if (!isPlaying) {
      if ((lineByLine || isDictationMode) && cleanSubtitles.length > 0) {
        const targetSentence = cleanSubtitles[activeSentenceIndex] || cleanSubtitles[0];
        // If parked at sentence completion or waiting for next line, Spacebar / Play REPLAYS this sentence!
        if (isWaitingForNextLineRef.current || isAtLineEndRef.current) {
          isWaitingForNextLineRef.current = false;
          isAtLineEndRef.current = null;
          lastPausedLineIdRef.current = null;
          setCurrentTime(targetSentence.start);
          playerRef.current?.seekTo(targetSentence.start);
          playerRef.current?.play();
          if (isConnected) {
            broadcastAction({
              type: 'PLAY',
              payload: { time: targetSentence.start, timestamp: Date.now() }
            });
            syncPlayback({
              activeLineId: targetSentence.id,
              time: targetSentence.start,
              isPlaying: true
            });
          }
          showToast(`↺ REPLAYING SENTENCE ${activeSentenceIndex + 1}`);
          return;
        }
      }

      lastPausedLineIdRef.current = null;
      isWaitingForNextLineRef.current = false;
      playerRef.current?.play();
      if (isConnected) {
        broadcastAction({
          type: 'PLAY',
          payload: { time: currentTime, timestamp: Date.now() }
        });
        syncPlayback({
          time: currentTime,
          isPlaying: true
        });
      }
    } else {
      playerRef.current?.pause();
      if (isConnected) {
        broadcastAction({
          type: 'PAUSE',
          payload: { time: currentTime }
        });
        syncPlayback({
          time: currentTime,
          isPlaying: false
        });
      }
    }
  };

  // Jump to specific subtitle line (synced across room if connected)
  const handleSelectLine = (line: SubtitleLine, broadcast = true) => {
    const idx = cleanSubtitles.findIndex(l => l.id === line.id);
    if (idx !== -1) {
      setActiveSentenceIndex(idx);
    }
    isWaitingForNextLineRef.current = false;
    isAtLineEndRef.current = null;
    lastPausedLineIdRef.current = null;
    setCurrentTime(line.start);
    playerRef.current?.seekTo(line.start);
    playerRef.current?.play();

    if (isConnected && broadcast) {
      broadcastAction({
        type: 'SYNC_CAPTION',
        payload: {
          lineId: line.id,
          start: line.start,
          autoPlay: true,
          timestamp: Date.now()
        }
      });
      syncPlayback({
        activeLineId: line.id,
        time: line.start,
        isPlaying: true
      });
    }
  };

  // Previous Line navigation (< or ArrowLeft)
  const handlePrevLine = () => {
    if (!cleanSubtitles.length) return;

    const prevIdx = Math.max(0, activeSentenceIndex - 1);
    const prevSentence = cleanSubtitles[prevIdx];
    setActiveSentenceIndex(prevIdx);
    isWaitingForNextLineRef.current = false;
    isAtLineEndRef.current = null;
    lastPausedLineIdRef.current = null;

    setCurrentTime(prevSentence.start);
    playerRef.current?.seekTo(prevSentence.start);
    playerRef.current?.play();

    if (isConnected) {
      broadcastAction({
        type: 'SYNC_CAPTION',
        payload: {
          lineId: prevSentence.id,
          start: prevSentence.start,
          autoPlay: true,
          timestamp: Date.now()
        }
      });
      syncPlayback({
        activeLineId: prevSentence.id,
        time: prevSentence.start,
        isPlaying: true
      });
    }
    showToast(`⏮️ SENTENCE ${prevIdx + 1}`);
  };

  // Next Line navigation (> or ArrowRight)
  const handleNextLine = () => {
    if (!cleanSubtitles.length) return;

    if (activeSentenceIndex < cleanSubtitles.length - 1) {
      const nextIdx = activeSentenceIndex + 1;
      const nextSentence = cleanSubtitles[nextIdx];
      setActiveSentenceIndex(nextIdx);
      isWaitingForNextLineRef.current = false;
      isAtLineEndRef.current = null;
      lastPausedLineIdRef.current = null;

      // In line-by-line mode:
      // If currentTime is before nextSentence.start (in silence/scenery), play continuously from current position through the video scene!
      // If already past nextSentence.start, seek to nextSentence.start.
      if (currentTime < nextSentence.start) {
        playerRef.current?.play();
        showToast(`▶ CONTINUING TO SENTENCE ${nextIdx + 1}`);
      } else {
        setCurrentTime(nextSentence.start);
        playerRef.current?.seekTo(nextSentence.start);
        playerRef.current?.play();
      }

      if (isConnected) {
        broadcastAction({
          type: 'SYNC_CAPTION',
          payload: {
            lineId: nextSentence.id,
            start: nextSentence.start,
            autoPlay: true,
            timestamp: Date.now()
          }
        });
        syncPlayback({
          activeLineId: nextSentence.id,
          time: Math.min(currentTime, nextSentence.start),
          isPlaying: true
        });
      }
    } else {
      showToast("🏆 ALL CLIP DIALOGUE COMPLETED!");
    }
  };

  const handleSelectMode = (mode: 'slow' | 'normal') => {
    setPlaybackMode(mode);
    const rate = mode === 'slow' ? 0.75 : 1;
    playerRef.current?.setPlaybackRate(rate);
    if (isConnected) {
      broadcastAction({
        type: 'SET_TEMPO',
        payload: { mode, rate }
      });
      syncPlayback({ playbackRate: rate });
    }
  };

  // Export full authentic subtitle transcript to Focus Reader Studio
  const handleExportToReader = () => {
    if (!currentClip || !currentClip.subtitles || currentClip.subtitles.length === 0) {
      showToast("⚠️ No subtitles available to export");
      return;
    }

    const reconstructed = reconstructSubtitlesSemantically(currentClip.subtitles);
    const sourceList = reconstructed && reconstructed.length > 0 ? reconstructed : currentClip.subtitles;
    const sentences = sourceList
      .map(s => s.text.trim())
      .filter(Boolean);

    if (sentences.length === 0) {
      showToast("⚠️ Subtitles are empty");
      return;
    }

    // Group sentences into clean, readable paragraphs of 3 sentences each
    const paragraphs: string[] = [];
    for (let i = 0; i < sentences.length; i += 3) {
      paragraphs.push(sentences.slice(i, i + 3).join(' '));
    }
    const fullText = paragraphs.join('\n\n');

    // Store in localStorage for FocusFlow Reader bootstrap
    try {
      localStorage.setItem('focusflow_imported_text', fullText);
    } catch (e) {
      console.warn("Could not save to localStorage:", e);
    }

    // Broadcast live event in case Focus Reader is currently mounted
    window.dispatchEvent(new CustomEvent('toolker:import-reader-text', {
      detail: { text: fullText }
    }));

    showToast("📖 Exporting full subtitles to Reader...");

    // Immediate navigation to Reader
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('mode');
      url.hash = '#reader';
      window.history.pushState({}, '', url.toString());
    } catch (_) {}

    window.location.hash = '#reader';
    if (onNavigate) {
      onNavigate('reader');
    }
  };

  const handleStartHoldRecord = async () => {
    if (isVideoPlayLocked && isPartnerRecording) {
      showToast("⚠️ PARTNER IS RECORDING // RECORDING LOCKED");
      return;
    }
    playerRef.current?.pause();
    setIsPlaying(false);
    if (isConnected) {
      syncRecordingState(true);
      broadcastAction({
        type: 'PARTNER_RECORDING_STATE',
        payload: { isRecording: true, userId: peerId }
      });
      syncPlayback({ isPlaying: false });
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      let mimeType = '';
      if (typeof MediaRecorder !== 'undefined') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          mimeType = 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/webm')) {
          mimeType = 'audio/webm';
        } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
          mimeType = 'audio/mp4';
        } else if (MediaRecorder.isTypeSupported('audio/ogg')) {
          mimeType = 'audio/ogg';
        }
      }
      recordedMimeTypeRef.current = mimeType || 'audio/webm';

      const options = mimeType ? { mimeType } : undefined;
      const mediaRecorder = options ? new MediaRecorder(stream, options) : new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      mediaRecorder.start(100);
      recordStartTimeRef.current = Date.now();
      setIsRecordingShadow(true);
      setRecordingDuration(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordingDuration(prev => prev + 1);
      }, 1000);
    } catch (err) {
      console.error("Microphone access denied:", err);
      showToast("⚠️ Microphone access denied");
      if (isConnected) {
        syncRecordingState(false);
        broadcastAction({
          type: 'PARTNER_RECORDING_STATE',
          payload: { isRecording: false, userId: peerId }
        });
      }
    }
  };

  const handleStopHoldRecord = (shouldSend: boolean) => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }

    if (isConnected) {
      syncRecordingState(false);
      broadcastAction({
        type: 'PARTNER_RECORDING_STATE',
        payload: { isRecording: false, userId: peerId }
      });
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      if (shouldSend) {
        mediaRecorderRef.current.onstop = async () => {
          const mime = recordedMimeTypeRef.current || 'audio/webm';
          const audioBlob = new Blob(chunksRef.current, { type: mime });
          if (audioBlob.size > 0) {
            const exactDuration = Math.max(0.5, (Date.now() - (recordStartTimeRef.current || Date.now())) / 1000);
            latestAudioDurationRef.current = exactDuration;
            const base64 = await blobToBase64(audioBlob);
            setLatestLocalAudio(base64);

            // Auto-play locally immediately
            stopAllAudio();
            playStandardAudio(base64);

            // Broadcast to partner in room with exact duration
            if (isConnected) {
              broadcastAction({ 
                type: 'AUDIO_SYNC', 
                payload: { audioBase64: base64, duration: exactDuration } 
              });
              syncAudio(base64, exactDuration);
              showToast("✓ SHADOW SENT TO PARTNER");
            } else {
              showToast("✓ SHADOW RECORDED (STANDALONE)");
            }
          }
          if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop());
            streamRef.current = null;
          }
        };
        mediaRecorderRef.current.stop();
      } else {
        handleCancelHoldRecord();
        return;
      }
    } else if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }

    setIsRecordingShadow(false);
    setRecordingDuration(0);
  };

  const handleCancelHoldRecord = () => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (isConnected) {
      syncRecordingState(false);
      broadcastAction({
        type: 'PARTNER_RECORDING_STATE',
        payload: { isRecording: false, userId: peerId }
      });
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.onstop = null;
      mediaRecorderRef.current.stop();
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setIsRecordingShadow(false);
    setRecordingDuration(0);
    showToast("✕ RECORDING CANCELLED");
  };

  return (
    <div className="min-h-screen bg-[#d8d2c4] text-[#1c1d20] flex flex-col items-center justify-start overflow-y-auto font-sans p-2 sm:p-6 pb-56 sm:pb-64 relative">
      
      {/* Toast Notification Banner */}
      {toastMessage && (
        <div className="fixed top-4 sm:top-5 left-1/2 -translate-x-1/2 z-50 bg-[#16171a] text-[#ebe6d8] border-2 border-[#cf573c] px-4 sm:px-5 py-2 sm:py-2.5 rounded-full font-mono text-[11px] sm:text-xs font-bold uppercase shadow-[4px_4px_0px_#18191c] sm:shadow-[5px_5px_0px_#18191c] flex items-center gap-2 transition-all">
          <span className="w-2.5 h-2.5 rounded-full bg-[#cf573c] animate-pulse shrink-0" />
          <span className="truncate max-w-[280px] sm:max-w-none">{toastMessage}</span>
        </div>
      )}

      <div className="w-full max-w-4xl mx-auto flex flex-col gap-3.5 sm:gap-6">
        {/* 1. TOP BAR: Navigation, Title, and Library Selector */}
        <header className="bg-[#e4dfd3] p-2 sm:p-3 rounded-lg border-2 border-[#1c1d20] shadow-[3px_3px_0px_#18191c] sm:shadow-[5px_5px_0px_#18191c] relative flex flex-wrap md:flex-nowrap items-center justify-between gap-2 sm:gap-3">
          <div className="absolute top-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>
          <div className="absolute bottom-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>
          
          <div className="order-1 flex items-center gap-1.5 shrink-0 ml-1">
            <SectionNavigator activeMode="shadowing" onSelectMode={onNavigate} />
          </div>

          <div className="order-3 md:order-2 w-full md:w-auto md:flex-1 min-w-0 px-1 pt-1.5 border-t border-[#1c1d20]/10 md:border-t-0 md:pt-0 flex flex-col items-center text-center">
             <span className="font-mono text-[8.5px] sm:text-[10px] font-bold tracking-widest text-[#5c5950] uppercase mb-0.5 truncate max-w-full">
                SHADOWING STUDIO // CLIP
             </span>
             <h1 className="font-sans text-xs sm:text-base md:text-lg font-bold text-[#1c1d20] truncate max-w-full tracking-tight uppercase">
               {currentClip?.title || "NO CLIP SELECTED"}
             </h1>
          </div>

          <div className="order-2 md:order-3 flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Active Users Indicator Pill with Hover / Tap Dropdown */}
            <div 
              ref={membersDropdownRef} 
              className="relative"
              onMouseEnter={() => setShowMembersDropdown(true)}
              onMouseLeave={() => setShowMembersDropdown(false)}
            >
              <button
                type="button"
                onClick={() => setShowMembersDropdown(prev => !prev)}
                aria-expanded={showMembersDropdown}
                className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 bg-[#16171a] hover:bg-[#24252a] text-[#ebe6d8] border-2 border-[#1c1d20] shadow-[2px_2px_0px_#18191c] rounded-md font-mono text-[10px] sm:text-xs font-bold uppercase transition-all select-none cursor-pointer active:translate-y-0.5 active:shadow-[0px_0px_0px_#18191c]"
                title="Active users in room (click to toggle list)"
              >
                <span className={`w-2 h-2 rounded-full ${isConnected ? 'bg-[#3d7a4d] animate-pulse' : 'bg-[#eab308]'}`} />
                <span>👥 {activeUserCount}</span>
                <span className={`text-[8px] text-[#a09c91] transition-transform duration-100 ${showMembersDropdown ? 'rotate-180' : ''}`}>▾</span>
              </button>

              {/* Click-toggled Dropdown showing active user names */}
              {showMembersDropdown && (
                <div className="absolute top-full left-0 sm:left-auto sm:right-0 mt-1.5 w-52 sm:w-60 bg-[#16171a] border-2 border-[#1c1d20] shadow-[4px_4px_0px_#18191c] rounded-md p-2.5 z-50 font-mono flex flex-col gap-1.5 animate-in fade-in zoom-in-95 duration-100">
                  <div className="flex items-center justify-between border-b border-[#2b2c31] pb-1.5 mb-1">
                    <span className="text-[9px] uppercase tracking-wider text-[#a09c91] font-bold">
                      {isConnected ? `Room Active (${activeUserCount})` : 'Solo Session (1)'}
                    </span>
                    <span className="w-1.5 h-1.5 rounded-full bg-[#3d7a4d]" />
                  </div>

                  <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
                    {roomMembers.map((m) => (
                      <div key={m.id} className="flex items-center justify-between text-xs px-1.5 py-1 rounded bg-[#24252a]/60">
                        <span className="text-[#ebe6d8] font-bold truncate max-w-[130px]">
                          {m.name} {m.isSelf && <span className="text-[#3d7a4d] font-normal">(You)</span>}
                        </span>
                        <span className="text-[8.5px] uppercase text-[#a09c91] bg-[#16171a] px-1 py-0.5 rounded border border-[#3e4049]">
                          {m.isHost ? '👑 HOST' : 'ACTIVE'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <RoomShareButton 
              modeName="shadowing" 
              initialClip={currentClip}
              onClipSync={() => currentClip && syncClip(currentClip)} 
            />

            <button
              onClick={() => setIsLibraryOpen(true)}
              title="Switch Video or Paste YouTube URL"
              className="text-[10px] sm:text-xs font-mono font-bold uppercase bg-[#476171] hover:bg-[#374c59] text-[#fbf8f2] border-2 border-[#1c1d20] shadow-[2px_2px_0px_#18191c] px-2.5 sm:px-3.5 py-1.5 rounded-md transition-all active:translate-y-0.5 active:shadow-[0px_0px_0px_#18191c] flex items-center justify-center"
            >
              CLIPS 🎬
            </button>
          </div>
        </header>

        {/* 2. VIDEO VIEWPORT */}
        <div className="bg-[#e4dfd3] p-1.5 sm:p-4 rounded-lg border-2 border-[#1c1d20] shadow-[3px_3px_0px_#18191c] sm:shadow-[5px_5px_0px_#18191c] relative w-full flex justify-center min-h-0 sm:min-h-[300px]">
          <div className="absolute top-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>
          <div className="absolute top-2 right-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>
          <div className="absolute bottom-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>
          <div className="absolute bottom-2 right-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>

          {currentClip ? (
            <div className="w-full max-w-3xl flex flex-col border-2 border-[#1c1d20] bg-[#e4dfd3] rounded-md overflow-hidden z-10">
              <div className="w-full bg-black shadow-[inset_0_0_10px_rgba(0,0,0,0.5)] relative">
                <YouTubePlayer
                  ref={playerRef}
                  videoId={currentClip.youtubeId}
                  playbackRate={playbackMode === 'slow' ? 0.75 : 1}
                  initialTime={currentTime}
                  onTimeUpdate={(time) => setCurrentTime(time)}
                  onStateChange={(playing) => {
                    if (playing && isVideoPlayLocked) {
                      playerRef.current?.pause();
                      setIsPlaying(false);
                      showToast(isPartnerRecording ? "⚠️ PARTNER IS RECORDING // VIDEO LOCKED" : "⚠️ RECORDING IN PROGRESS // VIDEO LOCKED");
                      return;
                    }
                    setIsPlaying(playing);
                  }}
                  onDurationChange={(d) => setDuration(d)}
                  onOpenLibrary={() => setIsLibraryOpen(true)}
                />
                {isVideoPlayLocked && (
                  <div
                    onClick={() => showToast(isPartnerRecording ? "⚠️ PARTNER IS RECORDING // VIDEO LOCKED" : "⚠️ RECORDING IN PROGRESS // VIDEO LOCKED")}
                    className="absolute inset-0 z-20 cursor-not-allowed bg-transparent"
                    title={isPartnerRecording ? "Partner is recording — video locked" : "Recording in progress — video locked"}
                  />
                )}
              </div>
              <CustomTimeline 
                currentTime={currentTime}
                duration={duration}
                onScrub={(t) => {
                  setCurrentTime(t);
                  const targetIdx = findSentenceIndexByTime(t, cleanSubtitles);
                  if (targetIdx !== activeSentenceIndex) {
                    setActiveSentenceIndex(targetIdx);
                    if (cleanSubtitles[targetIdx]) {
                      lastActiveLineRef.current = cleanSubtitles[targetIdx];
                    }
                  }
                }}
                onSeek={(t) => {
                  handleTimelineSeek(t);
                }}
              />
            </div>
          ) : (
            <div className="w-full max-w-3xl flex flex-col items-center justify-center border-2 border-[#1c1d20] bg-[#16171a] rounded-md overflow-hidden z-10 text-center p-8">
              <span className="text-4xl mb-4">🎬</span>
              <h2 className="font-mono font-bold text-[#ebe6d8] uppercase tracking-wide mb-2">No Video Loaded</h2>
              <p className="font-mono text-xs text-[#a0a4b5] max-w-md">Click the CLIPS button to import a YouTube video URL and start shadowing.</p>
              <button
                onClick={() => setIsLibraryOpen(true)}
                className="mt-6 text-xs font-mono font-bold uppercase bg-[#cf573c] hover:bg-[#a83f2a] text-[#ebe6d8] border-2 border-[#1c1d20] shadow-[2px_2px_0px_#18191c] px-6 py-3 rounded-md transition-all active:translate-y-0.5 active:shadow-[0px_0px_0px_#18191c]"
              >
                OPEN LIBRARY
              </button>
            </div>
          )}
        </div>

        {/* 3. SUBTITLE STAGE */}
        <div className="bg-[#e4dfd3] rounded-lg border-2 border-[#1c1d20] shadow-[5px_5px_0px_#18191c] relative w-full flex-1 flex flex-col items-center">
          {currentClip ? (
            <SubtitleStage
              subtitles={cleanSubtitles}
              currentTime={currentTime}
              onSelectLine={handleSelectLine}
              isLineByLine={lineByLine || isDictationMode}
              activeSentenceIndex={activeSentenceIndex}
              isDictationMode={isDictationMode}
              onToggleDictationMode={handleToggleDictationMode}
              maskMode={maskMode}
              onToggleMaskMode={handleToggleMaskMode}
              showTranslation={showTranslation}
              onToggleTranslation={handleToggleTranslation}
              captionLang={captionLang}
              onSelectCaptionLang={handleSelectCaptionLang}
              isTranslatingCaption={isTranslatingCaption}
              translatingTargetLang={translatingTargetLang}
              captionTranslations={captionTranslations}
              onLineCompleted={handleLineCompleted}
              onReplayLine={handleReplayActiveLine}
              isSyncing={isAutoHealingSubtitles}
              syncError={subtitlesError}
              onOpenLibrary={() => setIsLibraryOpen(true)}
              onExportToReader={handleExportToReader}
            />
          ) : (
            <div className="flex items-center justify-center h-full w-full opacity-50">
               <span className="font-mono text-sm font-bold text-[#5c5950] uppercase tracking-widest">Awaiting Video Subtitles...</span>
            </div>
          )}
        </div>
      </div>

      {/* 4. FLOATING TACTILE CONTROL DOCK WITH HOLD-TO-RECORD */}
      <ControlDock
        isPlaying={isPlaying}
        onTogglePlay={handleTogglePlay}
        onPrevLine={handlePrevLine}
        onNextLine={handleNextLine}
        playbackMode={playbackMode}
        onSelectMode={handleSelectMode}
        autoPause={lineByLine}
        onToggleAutoPause={handleToggleLineByLine}
        isInRoom={isConnected}
        onStartHoldRecord={handleStartHoldRecord}
        onStopHoldRecord={handleStopHoldRecord}
        onCancelHoldRecord={handleCancelHoldRecord}
        isRecordingShadow={isRecordingShadow}
        recordingDuration={recordingDuration}
        isDictationMode={isDictationMode}
        onToggleDictationMode={handleToggleDictationMode}
        hasLocalAudio={!!latestLocalAudio}
        isPlayingLocalAudio={isPlayingLocalAudio}
        onTogglePlayLocalAudio={handleTogglePlayLocalAudio}
        hasPartnerAudio={!!latestPartnerAudio || !!latestLocalAudio || hasPartnerInteracted}
        hasUnreadPartnerAudio={hasUnreadPartnerAudio}
        isPlayingPartnerAudio={isPlayingPartnerAudio}
        onTogglePlayPartnerAudio={handleTogglePlayPartnerAudio}
        isVideoPlayLocked={isVideoPlayLocked}
        isPartnerRecording={isPartnerRecording}
        isPartnerListeningToMyAudio={isPartnerListeningToMyAudio}
        partnerAudioProgress={0}
        audioPlaybackStartTime={
          isPlayingPartnerAudio 
            ? localPlaybackStartTime 
            : (partnerAudioStatus?.startTime || partnerAudioStatus?.timestamp || 0)
        }
        audioPlaybackDuration={
          isPlayingPartnerAudio 
            ? localPlaybackDuration 
            : ((partnerAudioStatus?.duration && partnerAudioStatus.duration > 0) 
                ? partnerAudioStatus.duration 
                : (latestAudioDurationRef.current || 3.0))
        }
      />

      {/* 5. MODALS */}
      {isLibraryOpen && (
        <VideoLibraryModal
          currentClipId={currentClip?.id || null}
          onSelectClip={(newClip) => {
            const cleanClip = {
              ...newClip,
              subtitles: reconstructSubtitlesSemantically(newClip.subtitles || [])
            };
            setCurrentClip(cleanClip);
            setCurrentTime(0);
            if (roomId) {
              syncClip(newClip);
            }
          }}
          onClose={() => setIsLibraryOpen(false)}
        />
      )}
    </div>
  );
};

export default ShadowingStudio;
