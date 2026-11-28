
let globalAudio: HTMLAudioElement | null = null;
let globalSource: AudioBufferSourceNode | null = null;
let globalCtx: AudioContext | null = null;

export function stopAllAudio() {
  if (globalAudio) {
    globalAudio.pause();
    globalAudio = null;
  }
  if (globalSource) {
    try { globalSource.stop(); } catch(e) {}
    globalSource = null;
  }
}

export function decodeBase64(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

export async function decodeAudioData(
  data: Uint8Array,
  ctx: AudioContext,
  sampleRate: number = 24000,
  numChannels: number = 1
): Promise<AudioBuffer> {
  const dataInt16 = new Int16Array(data.buffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
  }
  return buffer;
}

export async function playPcmBuffer(data: Uint8Array, onEnded?: () => void) {
  stopAllAudio();
  if (!globalCtx) {
    globalCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
  }
  const buffer = await decodeAudioData(data, globalCtx);
  const source = globalCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(globalCtx.destination);
  source.onended = () => {
    if (onEnded) onEnded();
    globalSource = null;
  };
  source.start();
  globalSource = source;
}

export async function playPcmAudio(base64Audio: string, onEnded?: () => void) {
  const data = decodeBase64(base64Audio);
  await playPcmBuffer(data, onEnded);
}

export function playStandardAudio(base64OrDataUri: string, onEnded?: () => void): HTMLAudioElement {
  stopAllAudio();
  const src = base64OrDataUri.startsWith('data:') 
    ? base64OrDataUri 
    : `data:audio/webm;base64,${base64OrDataUri}`;
  const audio = new Audio(src);
  audio.onended = () => {
    if (onEnded) onEnded();
    globalAudio = null;
  };
  audio.onerror = (e) => {
    console.warn("Audio playback error:", e);
    if (onEnded) onEnded();
    globalAudio = null;
  };
  const playPromise = audio.play();
  if (playPromise !== undefined) {
    playPromise.catch((err) => {
      console.warn("Audio playback interrupted or blocked:", err);
      if (onEnded) onEnded();
      globalAudio = null;
    });
  }
  globalAudio = audio;
  return audio;
}

export function playStandardAudioWithProgress(
  base64OrDataUri: string,
  onProgress?: (progress: number, currentTime: number, duration: number) => void,
  onEnded?: () => void,
  expectedDuration?: number
): HTMLAudioElement {
  stopAllAudio();
  const src = base64OrDataUri.startsWith('data:') 
    ? base64OrDataUri 
    : `data:audio/webm;base64,${base64OrDataUri}`;
  const audio = new Audio(src);
  let animFrameId: number | null = null;
  let hasResolvedDuration = false;
  let resolvedDuration = (expectedDuration && expectedDuration > 0) ? expectedDuration : 0;

  // Resolve duration across browsers (including Chrome MediaRecorder WebM Infinity bug)
  const handleDuration = () => {
    if (audio.duration && isFinite(audio.duration) && audio.duration > 0) {
      resolvedDuration = audio.duration;
      hasResolvedDuration = true;
    } else if (audio.duration === Infinity && !hasResolvedDuration) {
      // Chrome MediaRecorder WebM trick: seek to high number to calculate duration, then reset to 0
      audio.currentTime = 1e101;
      audio.ontimeupdate = () => {
        audio.ontimeupdate = null;
        if (isFinite(audio.duration) && audio.duration > 0) {
          resolvedDuration = audio.duration;
          hasResolvedDuration = true;
        }
        audio.currentTime = 0;
      };
    }
  };

  audio.addEventListener('loadedmetadata', handleDuration);
  audio.addEventListener('durationchange', handleDuration);

  const trackProgress = () => {
    if (!audio || audio.paused || audio.ended) {
      animFrameId = null;
      return;
    }

    if (audio.duration && isFinite(audio.duration) && audio.duration > 0) {
      resolvedDuration = audio.duration;
    }

    const dur = resolvedDuration || expectedDuration || 0;
    if (dur > 0) {
      const cur = audio.currentTime;
      const prog = Math.min(1, Math.max(0, cur / dur));
      if (onProgress) onProgress(prog, cur, dur);
    } else if (onProgress) {
      // Even if duration is resolving, report current playback activity
      onProgress(0, audio.currentTime, 0);
    }

    // Keep RAF loop running continuously during playback
    animFrameId = requestAnimationFrame(trackProgress);
  };

  const cleanup = () => {
    if (animFrameId) cancelAnimationFrame(animFrameId);
    animFrameId = null;
  };

  audio.onplay = () => {
    if (!animFrameId) {
      animFrameId = requestAnimationFrame(trackProgress);
    }
  };
  audio.onended = () => {
    cleanup();
    if (onProgress) onProgress(1, resolvedDuration || audio.duration || 0, resolvedDuration || audio.duration || 0);
    if (onEnded) onEnded();
    globalAudio = null;
  };
  audio.onerror = (e) => {
    cleanup();
    console.warn("Audio playback error:", e);
    if (onEnded) onEnded();
    globalAudio = null;
  };
  audio.onpause = () => {
    cleanup();
  };

  const playPromise = audio.play();
  if (playPromise !== undefined) {
    playPromise.catch((err) => {
      cleanup();
      console.warn("Audio playback interrupted or blocked:", err);
      if (onEnded) onEnded();
      globalAudio = null;
    });
  }
  globalAudio = audio;
  return audio;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      resolve(result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
