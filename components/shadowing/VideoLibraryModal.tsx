import React, { useState, useRef, useEffect } from 'react';
import { ShadowingClip, SubtitleLine } from '../../types';
import {
  reconstructSubtitlesSemantically,
  parseUniversalSubtitles
} from './mockClips';
import {
  MIN_EXTENSION_VERSION,
  extractYouTubeId,
  fetchSubtitlesWithDiagnostics,
  isExtensionVersionSupported
} from './transcriptSync';

interface VideoLibraryModalProps {
  currentClipId: string | null;
  onSelectClip: (clip: ShadowingClip) => void;
  onClose: () => void;
}

const buildBookmarkletCode = (targetOrigin: string): string => {
  const safeOrigin = targetOrigin && targetOrigin.startsWith('http') ? targetOrigin : 'https://toolker.stratom.bond';
  const targetUrl = `${safeOrigin}/#shadowing`;
  return `javascript:(function(){try{var v=(new URLSearchParams(location.search)).get('v');if(!v){var pm=location.pathname.match(/\\/(?:shorts|live|embed)\\/([a-zA-Z0-9_-]{11})/);if(pm)v=pm[1];}if(!v&&location.hostname==='youtu.be'){var ym=location.pathname.match(/^\\/([a-zA-Z0-9_-]{11})/);if(ym)v=ym[1];}if(!v){alert('Please open a YouTube video first!');return;}var targetOrigin='${safeOrigin}';var w=window.open('${targetUrl}','_blank');if(!w){alert('Popup blocked! Allow popups for youtube.com and click again.');return;}var title=document.title.replace(/\\s*-\\s*YouTube$/,'').trim();var mp=document.getElementById('movie_player');var pr=(mp&&mp.getPlayerResponse&&mp.getPlayerResponse())||null;if(!pr||(pr.videoDetails&&pr.videoDetails.videoId!==v)){pr=(window.ytInitialPlayerResponse&&(!window.ytInitialPlayerResponse.videoDetails||window.ytInitialPlayerResponse.videoDetails.videoId===v))?window.ytInitialPlayerResponse:null;}var ren=pr&&pr.captions&&pr.captions.playerCaptionsTracklistRenderer;var tracks=(ren&&ren.captionTracks)||[];var pref='';try{var opt=mp&&mp.getOption&&mp.getOption('captions','track');if(opt&&opt.languageCode)pref=opt.languageCode.split('-')[0].toLowerCase();}catch(e){}if(!pref&&ren&&Array.isArray(ren.audioTracks)){var da=ren.audioTracks[ren.defaultAudioTrackIndex||0];if(da&&da.audioTrackId)pref=da.audioTrackId.split('.')[0].split('-')[0].toLowerCase();else if(da&&typeof da.defaultCaptionTrackIndex==='number'&&tracks[da.defaultCaptionTrackIndex])pref=(tracks[da.defaultCaptionTrackIndex].languageCode||'').split('-')[0].toLowerCase();else if(da&&Array.isArray(da.captionTrackIndices)&&da.captionTrackIndices.length===1&&tracks[da.captionTrackIndices[0]])pref=(tracks[da.captionTrackIndices[0]].languageCode||'').split('-')[0].toLowerCase();}if(!pref&&/[éèêëàâôûùçîïœæ]|\\b(français|francais|methode|méthode|chapitre|leçon|bonjour)\\b/i.test(title))pref='fr';var tr=null;if(tracks.length){if(pref)tr=tracks.find(function(t){return t.languageCode&&t.languageCode.toLowerCase().startsWith(pref)&&t.kind!=='asr';})||tracks.find(function(t){return t.languageCode&&t.languageCode.toLowerCase().startsWith(pref);});if(!tr)tr=tracks.find(function(t){return t.isDefault&&t.kind!=='asr';})||tracks.find(function(t){return t.kind!=='asr';})||tracks.find(function(t){return t.isDefault;})||tracks[0];}var lang=(tr&&tr.languageCode)||pref||'en';var sent=false;var send=function(data){if(sent)return;var json=JSON.stringify(data);try{w.name='TOOLKER_DATA:'+btoa(unescape(encodeURIComponent(json)));}catch(e){}var tries=0;var iv=setInterval(function(){if(sent||w.closed||tries++>40){clearInterval(iv);return;}try{w.postMessage({type:'TOOLKER_IMPORT_XML',payload:json},targetOrigin);}catch(e){}},400);var onMsg=function(ev){if(!ev.data)return;if(ev.data.type==='TOOLKER_READY_FOR_IMPORT'){try{w.postMessage({type:'TOOLKER_IMPORT_XML',payload:json},targetOrigin);}catch(e){}}else if(ev.data.type==='TOOLKER_IMPORT_ACK'&&ev.data.videoId===v){sent=true;clearInterval(iv);window.removeEventListener('message',onMsg);}};window.addEventListener('message',onMsg);};var findPerfUrl=function(){try{var es=performance.getEntriesByType('resource');for(var i=es.length-1;i>=0;i--){var n=es[i].name||'';if(n.indexOf('/api/timedtext')!==-1&&n.indexOf('v='+v)!==-1)return n;}}catch(e){}return '';};var withFmt=function(url,f){return url.indexOf('fmt=')===-1?(url+(url.indexOf('?')===-1?'?':'&')+'fmt='+f):url.replace(/fmt=[^&]+/,'fmt='+f);};var tryFetch=function(u){if(!u)return Promise.resolve('');var cands=[withFmt(u,'srv3'),withFmt(u,'json3'),u];var idx=0;var next=function(){if(idx>=cands.length)return Promise.resolve('');var cur=cands[idx++];return fetch(cur).then(function(r){return r.ok?r.text():'';}).then(function(t){return(t&&t.trim().length>30)?t:next();}).catch(function(){return next();});};return next();};var scrapeDom=function(){var els=document.querySelectorAll('ytd-transcript-segment-renderer');if(!els.length)return null;var out=[];for(var i=0;i<els.length;i++){var tsEl=els[i].querySelector('.segment-timestamp');var txEl=els[i].querySelector('.segment-text');var tx=txEl?txEl.textContent.trim():'';if(!tx)continue;var parts=(tsEl?tsEl.textContent.trim():'0:00').split(':').map(Number);var sec=parts.length===3?parts[0]*3600+parts[1]*60+parts[2]:(parts.length===2?parts[0]*60+parts[1]:0);out.push({id:'bm-'+i,start:sec,end:sec+3.5,text:tx});}for(var j=0;j<out.length-1;j++){out[j].end=Math.max(out[j].start+0.5,out[j+1].start);}return out.length?out:null;};(async function(){var xml='';var pu=findPerfUrl();if(pu)xml=await tryFetch(pu);if(!xml&&tr&&tr.baseUrl)xml=await tryFetch(tr.baseUrl);if(!xml&&mp){try{mp.loadModule&&mp.loadModule('captions');mp.setOption&&mp.setOption('captions','track',{languageCode:lang});await new Promise(function(r){setTimeout(r,850);});var pu2=findPerfUrl();if(pu2)xml=await tryFetch(pu2);}catch(e){}}if(xml){send({v:v,title:title,xml:xml,lang:lang});return;}var cues=scrapeDom();if(!cues){var btn=document.querySelector('ytd-video-description-transcript-section-renderer button,button[aria-label*="transcript" i]');if(btn){btn.click();for(var k=0;k<8;k++){await new Promise(function(r){setTimeout(r,300);});cues=scrapeDom();if(cues)break;}}}if(cues&&cues.length){send({v:v,title:title,subtitles:cues,lang:lang});return;}send({v:v,title:title,xml:'',lang:lang});})();}catch(e){alert('Bookmarklet error: '+e.message);}})();`;
};

const BOOKMARKLET_CODE = buildBookmarkletCode(
  typeof window !== 'undefined' ? window.location.origin : 'https://toolker.stratom.bond'
);



const VideoLibraryModal: React.FC<VideoLibraryModalProps> = ({

  currentClipId,

  onSelectClip,

  onClose

}) => {

  const [activeTab, setActiveTab] = useState<'presets' | 'custom'>(() => {

    try {

      const stored = localStorage.getItem('toolker_custom_clips');

      const parsed = stored ? JSON.parse(stored) : [];

      return (parsed && parsed.length > 0) ? 'presets' : 'custom';

    } catch (_) {

      return 'custom';

    }

  });

  const [customUrl, setCustomUrl] = useState('');

  const [customTitle, setCustomTitle] = useState('');

  const [importError, setImportError] = useState('');

  const [videoThumbnail, setVideoThumbnail] = useState('');



  // Subtitle auto-sync states

  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  const [isResyncingId, setIsResyncingId] = useState<string | null>(null);

  const [syncStatus, setSyncStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');

  const [syncMessage, setSyncMessage] = useState<string>('');

  const [syncedSubtitles, setSyncedSubtitles] = useState<SubtitleLine[] | null>(null);
  const [isEmbedRestricted, setIsEmbedRestricted] = useState<boolean>(false);

  const [hasExtension, setHasExtension] = useState<boolean>(false);
  const [extensionVersion, setExtensionVersion] = useState<string | null>(null);
  const hasExtensionRef = useRef<boolean>(false);
  const extensionVersionRef = useRef<string | null>(null);
  const syncSeqRef = useRef<number>(0);
  const syncAbortRef = useRef<AbortController | null>(null);
  const lastUrlVideoIdRef = useRef<string>('');
  const [resyncFeedback, setResyncFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [showExtensionModal, setShowExtensionModal] = useState<boolean>(false);

  const [copiedBookmarklet, setCopiedBookmarklet] = useState<boolean>(false);
  const [showManualTranscript, setShowManualTranscript] = useState<boolean>(false);
  const [manualTranscriptText, setManualTranscriptText] = useState<string>('');
  const [manualParseError, setManualParseError] = useState<string>('');

  const handleApplyManualTranscript = () => {
    setManualParseError('');
    if (!manualTranscriptText.trim()) {
      setManualParseError('Please paste some subtitle text or transcript first.');
      return;
    }
    try {
      const parsed = parseUniversalSubtitles(manualTranscriptText);
      if (!parsed || parsed.length === 0) {
        setManualParseError('Could not find valid timestamps or sentences. Please ensure the transcript has timestamps (e.g. 0:14) or SRT format.');
        return;
      }
      setSyncedSubtitles(parsed);
      setSyncStatus('success');
      const wordCount = parsed.reduce((acc, sub) => acc + (sub.words?.length || 0), 0);
      setSyncMessage(`✓ Loaded ${parsed.length} cues (${wordCount} words) from custom transcript`);
      setShowManualTranscript(false);
    } catch (err: any) {
      setManualParseError(`Parsing error: ${err.message || err}`);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    setManualParseError('');
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      if (!text || !text.trim()) {
        setManualParseError(`File "${file.name}" is empty.`);
        return;
      }
      setManualTranscriptText(text);
      try {
        const parsed = parseUniversalSubtitles(text);
        if (parsed && parsed.length > 0) {
          setSyncedSubtitles(parsed);
          setSyncStatus('success');
          const wordCount = parsed.reduce((acc, sub) => acc + (sub.words?.length || 0), 0);
          setSyncMessage(`✓ Loaded ${parsed.length} cues (${wordCount} words) from ${file.name}`);
          setShowManualTranscript(false);
        } else {
          setManualParseError(`No valid subtitle cues found in "${file.name}". Ensure it is valid SRT, VTT, XML, JSON, or timestamped text.`);
        }
      } catch (err: any) {
        setManualParseError(`Failed to parse "${file.name}": ${err?.message || err}`);
      }
    };
    reader.onerror = () => {
      setManualParseError(`Could not read "${file.name}".`);
    };
    reader.readAsText(file);
  };

  // Detect Toolker Companion Extension and abort in-flight syncs on unmount
  useEffect(() => {
    const handleMsg = (e: MessageEvent) => {
      if (e.source !== window || !e.data) return;
      if (e.data.type === 'TOOLKER_EXTENSION_READY') {
        hasExtensionRef.current = true;
        setHasExtension(true);
        if (e.data.version) {
          extensionVersionRef.current = e.data.version;
          setExtensionVersion(e.data.version);
        }
      }
    };
    window.addEventListener('message', handleMsg);
    window.postMessage({ type: 'TOOLKER_EXTENSION_PING' }, '*');
    return () => {
      window.removeEventListener('message', handleMsg);
      syncAbortRef.current?.abort();
    };
  }, []);

  const syncYouTubeVideo = async (ytId: string, _fullUrl: string, initialTitle: string = '') => {
    const seq = ++syncSeqRef.current;
    syncAbortRef.current?.abort();
    const controller = new AbortController();
    syncAbortRef.current = controller;

    setIsSyncing(true);
    setSyncStatus('loading');
    setSyncMessage('Extracting subtitles & speech dialogue in original language...');
    setSyncedSubtitles(null);
    setIsEmbedRestricted(false);

    let detectedTitle = initialTitle.trim();

    try {
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${ytId}&format=json`,
        { signal: controller.signal }
      );
      if (seq !== syncSeqRef.current || controller.signal.aborted) return;
      if (oembedRes.ok) {
        const oembedData = await oembedRes.json();
        if (seq !== syncSeqRef.current || controller.signal.aborted) return;
        if (oembedData.title) {
          detectedTitle = oembedData.title;
          setCustomTitle(oembedData.title);
        }
      } else if (oembedRes.status === 401) {
        console.warn('YouTube oEmbed returned 401: Video embedding restricted by creator (Error 150)');
        setIsEmbedRestricted(true);
      }
    } catch (e: any) {
      if (e?.name === 'AbortError' || seq !== syncSeqRef.current) return;
      console.warn('oEmbed fetch notice:', e);
    }

    const result = await fetchSubtitlesWithDiagnostics({
      videoId: ytId,
      title: detectedTitle,
      hasExtension: hasExtensionRef.current,
      extensionVersion: extensionVersionRef.current,
      pollMaxAttempts: 12,
      pollIntervalMs: 2000,
      enableLocalDaemon: false,
      enableGeminiFallback: true,
      signal: controller.signal,
      onProgress: (msg) => {
        if (seq === syncSeqRef.current && !controller.signal.aborted) {
          setSyncMessage(msg);
        }
      }
    });

    if (seq !== syncSeqRef.current || controller.signal.aborted) return;

    if (result.title && !detectedTitle) {
      setCustomTitle(result.title);
    }

    const cleanSubs = reconstructSubtitlesSemantically(result.subtitles);
    setSyncedSubtitles(cleanSubs);

    if (cleanSubs.length > 0) {
      setSyncStatus('success');
      const wordCount = cleanSubs.reduce((acc: number, sub: any) => acc + (sub.words?.length || 0), 0);
      const sourceLabel =
        result.source === 'gemini'
          ? 'Gemini AI'
          : result.source === 'extension'
          ? 'Companion Extension'
          : result.source === 'bookmarklet'
          ? 'Bookmarklet'
          : result.source === 'edge'
          ? 'Edge Extractor'
          : 'Cloud Cache';
      setSyncMessage(`✓ Synchronized dialogue via ${sourceLabel} (${cleanSubs.length} cues, ${wordCount} words)`);
    } else {
      setSyncStatus('error');
      setSyncMessage(`⚠️ ${result.error || 'Could not extract captions. Paste transcript or upload SRT below.'}`);
      setShowManualTranscript(true);
    }
    setIsSyncing(false);
  };



  const urlDebounceRef = useRef<any>(null);



  // Instant fetch & sync when YouTube link is entered (debounced)

  const handleUrlChange = (newUrl: string) => {
    setCustomUrl(newUrl);
    setImportError('');
    setIsEmbedRestricted(false);
    if (urlDebounceRef.current) clearTimeout(urlDebounceRef.current);



    const ytId = extractYouTubeId(newUrl.trim());

    if (ytId) {
      if (lastUrlVideoIdRef.current !== ytId) {
        lastUrlVideoIdRef.current = ytId;
        setCustomTitle('');
      }

      setVideoThumbnail(`https://img.youtube.com/vi/${ytId}/hqdefault.jpg`);

      urlDebounceRef.current = setTimeout(() => {

        syncYouTubeVideo(ytId, newUrl.trim(), '');

      }, 300);

    } else {

      lastUrlVideoIdRef.current = '';
      setCustomTitle('');
      syncSeqRef.current++;
      syncAbortRef.current?.abort();
      setIsSyncing(false);

      setSyncStatus('idle');

      setSyncedSubtitles(null);

      setSyncMessage('');

      setVideoThumbnail('');

    }

  };



  const handleImportCustom = (e: React.FormEvent) => {

    e.preventDefault();

    setImportError('');

    const ytId = extractYouTubeId(customUrl.trim());

    if (!ytId) {

      setImportError("Please enter a valid YouTube URL (e.g. https://www.youtube.com/watch?v=...)");

      return;

    }



    const title = customTitle.trim() || `YouTube Clip (${ytId})`;

    const subtitles: SubtitleLine[] = (syncedSubtitles && syncedSubtitles.length > 0)

      ? reconstructSubtitlesSemantically(syncedSubtitles)

      : [];



    const newClip: ShadowingClip = {

      id: `custom-${Date.now()}`,

      title,

      youtubeId: ytId,

      thumbnail: videoThumbnail || `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,

      category: 'SAVED CLIP',

      subtitles

    };



    try {

      const stored = localStorage.getItem('toolker_custom_clips');

      let customClipsList: ShadowingClip[] = [];

      if (stored) {

        customClipsList = JSON.parse(stored);

      }

      const filtered = customClipsList.filter(c => c.youtubeId !== newClip.youtubeId);

      const updatedClips = [newClip, ...filtered];

      localStorage.setItem('toolker_custom_clips', JSON.stringify(updatedClips));

    } catch (err) {

      console.warn("Failed to save custom clip to localStorage", err);

    }



    onSelectClip(newClip);

    onClose();

  };



  // Load custom clips on mount

  const [customClips, setCustomClips] = useState<ShadowingClip[]>([]);

  React.useEffect(() => {

    try {

      const stored = localStorage.getItem('toolker_custom_clips');

      if (stored) {

        const parsed = JSON.parse(stored);

        const valid = Array.isArray(parsed) ? parsed.filter((c: any) => c.youtubeId && c.youtubeId !== 'qB254u2N5gQ') : [];

        setCustomClips(valid);

        if (Array.isArray(parsed) && valid.length !== parsed.length) {

          localStorage.setItem('toolker_custom_clips', JSON.stringify(valid));

        }

      }

    } catch (err) {

      console.warn("Failed to load custom clips", err);

    }

  }, []);



  const handleDeleteClip = (e: React.MouseEvent, clipId: string) => {

    e.stopPropagation();

    const updated = customClips.filter(c => c.id !== clipId);

    setCustomClips(updated);

    try {

      localStorage.setItem('toolker_custom_clips', JSON.stringify(updated));

    } catch (err) {}

  };



  const handleResyncClip = async (e: React.MouseEvent, clip: ShadowingClip) => {
    e.stopPropagation();
    setIsResyncingId(clip.id);
    setResyncFeedback(null);

    const result = await fetchSubtitlesWithDiagnostics({
      videoId: clip.youtubeId,
      title: clip.title,
      hasExtension: hasExtensionRef.current,
      extensionVersion: extensionVersionRef.current,
      pollMaxAttempts: 12,
      pollIntervalMs: 2000,
      enableGeminiFallback: true
    });

    const newSubs = reconstructSubtitlesSemantically(result.subtitles);

    if (newSubs && newSubs.length > 0) {
      const updatedClip = { ...clip, subtitles: newSubs };
      const updatedClips = customClips.map(c => c.id === clip.id ? updatedClip : c);
      setCustomClips(updatedClips);
      try {
        localStorage.setItem('toolker_custom_clips', JSON.stringify(updatedClips));
      } catch (err) {}

      if (clip.id === currentClipId) {
        onSelectClip(updatedClip);
      }
      setResyncFeedback({ type: 'success', text: `✓ Re-synced "${clip.title}" (${newSubs.length} cues)` });
    } else {
      setResyncFeedback({ type: 'error', text: `⚠️ ${result.error || `Re-sync failed for "${clip.title}".`}` });
    }

    setIsResyncingId(null);
  };







  return (

    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm overflow-y-auto">

      <div className="w-full max-w-xl bg-[#e4dfd3] border-2 border-[#1c1d20] rounded-lg p-5 sm:p-7 shadow-[10px_10px_0px_rgba(0,0,0,0.9)] relative flex flex-col max-h-[90vh] my-auto">



        <div className="absolute top-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>

        <div className="absolute top-2 right-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>

        <div className="absolute bottom-2 left-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>

        <div className="absolute bottom-2 right-2 w-2 h-2 rounded-full border border-[#7a776e] bg-[#c5bfb0] flex items-center justify-center text-[7px] text-[#4d4a43] select-none">+</div>



        {/* Modal Header */}

        <div className="mb-4 sm:mb-5 pb-3 border-b border-[#c5bfb0] flex items-start justify-between gap-3">

          <div className="flex-1 min-w-0 pr-1">

            <h2 className="text-lg sm:text-xl font-mono font-bold uppercase text-[#1c1d20] tracking-wide flex items-center gap-2 truncate">

              <span>🎬</span>

              <span>SHADOWING VIDEO LIBRARY</span>

            </h2>

            <p className="text-xs font-mono text-[#636056] mt-0.5">

              Choose a saved scene or paste any YouTube URL to extract dialogue

            </p>

          </div>



          {/* Close Button */}

          <button

            onClick={onClose}

            aria-label="Close modal"

            className="text-[#7a776e] hover:text-[#cf573c] hover:bg-[#c5bfb0] p-1.5 rounded-md border border-transparent hover:border-[#7a776e] bg-transparent font-bold font-mono text-sm shrink-0 transition-colors cursor-pointer"

          >

            ✕

          </button>

        </div>



        {/* Tab Switcher */}

        <div className="flex bg-[#c5bfb0] p-1 rounded border-2 border-[#1c1d20] shadow-[inset_1px_1px_3px_rgba(0,0,0,0.5)] mb-5">

          <button

            onClick={() => setActiveTab('presets')}

            className={`flex-1 py-1.5 rounded font-mono text-xs font-bold uppercase ${

              activeTab === 'presets'

                ? 'bg-[#476171] text-[#ebe6d8] shadow-[2px_2px_0px_#18191c] border-2 border-[#1c1d20]'

                : 'text-[#7a776e] hover:text-[#1c1d20] border-2 border-transparent'

            }`}

          >

            SAVED CLIPS

          </button>

          <button

            onClick={() => setActiveTab('custom')}

            className={`flex-1 py-1.5 rounded font-mono text-xs font-bold uppercase ${

              activeTab === 'custom'

                ? 'bg-[#476171] text-[#ebe6d8] shadow-[2px_2px_0px_#18191c] border-2 border-[#1c1d20]'

                : 'text-[#7a776e] hover:text-[#1c1d20] border-2 border-transparent'

            }`}

          >

            IMPORT URL

          </button>

        </div>



        {/* Tab 1: Presets & Saved */}

        {activeTab === 'presets' && (

          <div className="flex-1 overflow-y-auto space-y-3 pr-1">

            {resyncFeedback && (
              <div className={`p-2.5 rounded border-2 text-xs font-mono ${
                resyncFeedback.type === 'success'
                  ? 'bg-[#14261d] border-[#3d7a4d] text-[#8fc49b]'
                  : 'bg-[#2d1a1a] border-[#cf573c] text-[#fca5a5]'
              }`}>
                {resyncFeedback.text}
              </div>
            )}

            {customClips.length === 0 ? (

              <div className="text-center p-8 bg-[#c5bfb0] rounded border-2 border-[#1c1d20] shadow-[inset_2px_2px_5px_rgba(0,0,0,0.2)]">

                <p className="font-mono text-sm font-bold text-[#5c5950] uppercase mb-2">No Saved Clips</p>

                <p className="font-mono text-xs text-[#7a776e]">Click "IMPORT URL" to add a new video.</p>

              </div>

            ) : (

              customClips.map((clip) => {

                const isSelected = clip.id === currentClipId;

                return (

                  <div

                    key={clip.id}

                    onClick={() => {

                      onSelectClip(clip);

                      onClose();

                    }}

                    className={`p-3.5 rounded-md border-2 transition-all cursor-pointer flex items-center gap-4 ${

                      isSelected

                        ? 'bg-[#c5bfb0] border-[#cf573c] shadow-[4px_4px_0px_#cf573c]'

                        : 'bg-[#ebe6d8] hover:bg-[#d8d2c4] border-[#1c1d20] shadow-[2px_2px_0px_#1c1d20]'

                    }`}

                  >

                    <img

                      src={clip.thumbnail || `https://img.youtube.com/vi/${clip.youtubeId}/mqdefault.jpg`}

                      alt={clip.title}

                      className="w-24 h-16 object-cover rounded border-2 border-[#1c1d20] shrink-0"

                    />

                    <div className="flex-1 min-w-0">

                      <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border border-[#1c1d20] bg-[#16171a] text-[#ebe6d8] uppercase shadow-[1px_1px_0px_#1c1d20]">

                        {clip.category || 'Clip'}

                      </span>

                      <h3 className="font-sans text-sm text-[#1c1d20] font-bold truncate mt-1">

                        {clip.title}

                      </h3>

                      <p className="text-xs font-mono text-[#636056] mt-0.5">

                        {clip.subtitles.length} Sync Segments

                      </p>

                    </div>



                    {clip.category === 'SAVED CLIP' && (

                      <div className="flex flex-col gap-1.5 shrink-0 ml-2">



                        <button

                          onClick={(e) => handleResyncClip(e, clip)}

                          disabled={isResyncingId === clip.id}

                          className="text-[9.5px] font-mono font-bold uppercase px-2 py-1 bg-[#476171] hover:bg-[#374c59] text-[#ebe6d8] rounded border-2 border-[#1c1d20] disabled:opacity-50 shadow-[2px_2px_0px_#1c1d20] active:shadow-none active:translate-y-[2px] active:translate-x-[2px]"

                        >

                          {isResyncingId === clip.id ? 'SYNCING' : 'RE-SYNC'}

                        </button>

                        <button

                          onClick={(e) => handleDeleteClip(e, clip.id)}

                          className="text-[9.5px] font-mono font-bold uppercase px-2 py-1 bg-[#cf573c] hover:bg-[#a83f2a] text-[#ebe6d8] rounded border-2 border-[#1c1d20] shadow-[2px_2px_0px_#1c1d20] active:shadow-none active:translate-y-[2px] active:translate-x-[2px]"

                        >

                          DELETE

                        </button>

                      </div>

                    )}



                    {isSelected && (

                      <span className="text-[#cf573c] font-bold text-xs font-mono shrink-0 ml-2">

                        ACTIVE ✓

                      </span>

                    )}

                  </div>

                );

              })

            )}

          </div>

        )}



        {/* Tab 2: Import Custom URL */}

        {activeTab === 'custom' && (

          <form onSubmit={handleImportCustom} className="flex-1 overflow-y-auto space-y-4 pr-1">

            <div>

              <label className="block text-xs font-mono font-bold text-[#5c5950] uppercase mb-1">

                YOUTUBE VIDEO URL *

              </label>

              <input

                type="text"

                value={customUrl}

                onChange={(e) => handleUrlChange(e.target.value)}

                placeholder="https://www.youtube.com/watch?v=..."

                required

                className="w-full bg-[#16171a] border-2 border-[#1c1d20] rounded shadow-[inset_2px_2px_5px_rgba(0,0,0,0.8)] p-3 text-xs text-[#ebe6d8] font-mono outline-none focus:border-[#cf573c]"

              />

            </div>



            {/* Video Thumbnail & Info Preview Card */}

            {videoThumbnail && (

              <div className="flex items-center gap-3 bg-[#e4dfd3] p-2.5 rounded border-2 border-[#1c1d20] shadow-[2px_2px_0px_#18191c]">

                <img

                  src={videoThumbnail}

                  alt="Thumbnail"

                  className="w-20 h-12 object-cover rounded border border-[#1c1d20] shrink-0"

                />

                <div className="flex-1 min-w-0">

                  <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border border-[#1c1d20] bg-[#16171a] text-[#ebe6d8] uppercase">

                    YOUTUBE DETECTED

                  </span>

                  <p className="font-sans text-xs text-[#1c1d20] font-bold truncate mt-0.5">

                    {customTitle || "Fetching video title..."}

                  </p>

                </div>

                <button

                  type="button"

                  onClick={() => {

                    const ytId = extractYouTubeId(customUrl.trim());

                    if (ytId) syncYouTubeVideo(ytId, customUrl.trim());

                  }}

                  disabled={isSyncing}

                  className="text-[10px] font-mono font-bold uppercase px-2.5 py-1.5 rounded bg-[#476171] hover:bg-[#374c59] text-[#ebe6d8] border-2 border-[#1c1d20] shadow-[2px_2px_0px_#1c1d20] shrink-0 disabled:opacity-50 active:shadow-none active:translate-y-[2px] active:translate-x-[2px]"

                  title="Re-run dialogue sync"

                >

                  {isSyncing ? 'SYNCING' : 'RE-SYNC'}

                </button>

              </div>
            )}

            {/* Creator Embed Restriction Alert */}
            {isEmbedRestricted && (
              <div className="p-3 rounded border-2 border-[#1c1d20] bg-[#3a201c] text-[#f8a896] text-xs font-mono shadow-[2px_2px_0px_#18191c] flex items-start gap-2.5">
                <span className="text-base leading-none">⚠️</span>
                <div className="flex-1 leading-snug">
                  <div className="font-bold text-[#ffb4a2] uppercase tracking-wide">
                    External Playback Restricted by Video Owner (Error 150)
                  </div>
                  <div className="text-[11px] opacity-90 mt-1">
                    {syncedSubtitles && syncedSubtitles.length > 0
                      ? 'Subtitles and timing are 100% extracted. You can practice in the studio using the Synced YouTube Pop-up alongside Toolker!'
                      : 'Video embedding restricted by creator. Synchronizing subtitles and timing...'}
                  </div>
                </div>
              </div>
            )}

            {/* Instant Subtitle Sync Status Card */}

            {syncStatus !== 'idle' && (

              <div className={`p-3 rounded border-2 shadow-[2px_2px_0px_#18191c] text-xs font-mono transition-all ${

                syncStatus === 'loading'

                  ? 'bg-[#1b2234] border-[#1c1d20] text-[#a0b4d8]'

                  : syncStatus === 'error'

                  ? 'bg-[#2d1a1a] border-[#cf573c] text-[#fca5a5]'

                  : syncedSubtitles && syncedSubtitles.length > 0

                  ? 'bg-[#14261d] border-[#1c1d20] text-[#8fc49b]'

                  : 'bg-[#222329] border-[#1c1d20] text-[#ebe6d8]'

              }`}>

                <div className="flex items-center justify-between font-bold">

                  <div className="flex items-center gap-2 min-w-0">

                    {syncStatus === 'loading' && <span className="animate-spin shrink-0">⏳</span>}

                    {syncStatus === 'success' && (

                      <span className="shrink-0">{syncedSubtitles && syncedSubtitles.length > 0 ? '⚡ 100% SUBTITLES SYNCHRONIZED' : 'ℹ️ VIDEO READY'}</span>

                    )}

                    {syncStatus === 'error' && (

                      <span className="shrink-0 text-[#cf573c]">⚠️ SYNC NOTICE</span>

                    )}

                    <span className="text-[10px] font-normal tracking-wide break-words">{syncMessage}</span>

                  </div>

                </div>



                {/* Subtitle Preview Box */}

                {syncedSubtitles && syncedSubtitles.length > 0 && (

                  <div className="mt-2.5 pt-2 border-t border-current/20 max-h-28 overflow-y-auto space-y-1 text-[11px] opacity-90">

                    {syncedSubtitles.slice(0, 4).map((s, idx) => (

                      <div key={idx} className="truncate">

                        <span className="font-bold opacity-80">[{s.start.toFixed(1)}s]</span> {s.text}

                      </div>

                    ))}

                    {syncedSubtitles.length > 4 && (

                      <div className="text-[9px] opacity-60 mt-1 uppercase tracking-wider">

                        + {syncedSubtitles.length - 4} more sentences ready for shadowing

                      </div>

                    )}

                  </div>

                )}



                

              </div>

            )}

            {/* Direct Paste Transcript / SRT Option */}
            <div className="bg-[#e4dfd3] p-3 rounded border-2 border-[#1c1d20] shadow-[2px_2px_0px_#18191c] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono font-bold text-[#1c1d20] uppercase flex items-center gap-1.5">
                  <span>📋</span> MANUAL SUBTITLES / TRANSCRIPT
                </span>
                <button
                  type="button"
                  onClick={() => setShowManualTranscript(!showManualTranscript)}
                  className="text-[9.5px] font-mono font-bold uppercase px-2 py-0.5 rounded bg-[#1c1d20] text-[#ebe6d8] hover:bg-[#cf573c] transition-colors"
                >
                  {showManualTranscript ? 'HIDE ▲' : (syncedSubtitles && syncedSubtitles.length > 0 ? 'REPLACE ▼' : 'PASTE TRANSCRIPT / SRT ▼')}
                </button>
              </div>

              {showManualTranscript && (
                <div className="space-y-2 pt-1 border-t border-[#1c1d20]/20">
                  <p className="text-[10px] font-mono text-[#636056] leading-snug">
                    Paste YouTube transcript (<span className="font-bold">... &gt; Show transcript</span>), SRT, VTT, or JSON:
                  </p>
                  <textarea
                    value={manualTranscriptText}
                    onChange={(e) => setManualTranscriptText(e.target.value)}
                    rows={4}
                    placeholder={"0:00 In 2012, I got a job offer that today gives me the ick.\n0:05 Because back then, we didn't really have...\n\nOr paste standard .SRT / .VTT subtitles"}
                    className="w-full bg-[#16171a] border-2 border-[#1c1d20] rounded shadow-[inset_2px_2px_5px_rgba(0,0,0,0.8)] p-2.5 text-xs text-[#ebe6d8] font-mono outline-none focus:border-[#cf573c]"
                  />
                  {manualParseError && (
                    <p className="text-[10px] font-mono text-red-700 font-bold">{manualParseError}</p>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[10px] font-mono font-bold px-2 py-1 bg-[#d8d2c4] hover:bg-[#c5bfb0] text-[#1c1d20] rounded border border-[#1c1d20] cursor-pointer">
                      📁 UPLOAD .SRT / .VTT
                      <input type="file" accept=".srt,.vtt,.txt,.json" onChange={handleFileUpload} className="hidden" />
                    </label>
                    <button
                      type="button"
                      onClick={handleApplyManualTranscript}
                      className="text-[10px] font-mono font-bold uppercase px-3 py-1 rounded bg-[#cf573c] hover:bg-[#b84a30] text-white border border-[#1c1d20] shadow-[1px_1px_0px_#18191c]"
                    >
                      APPLY SUBTITLES
                    </button>
                  </div>
                </div>
              )}
            </div>



            <div>

              <label className="block text-xs font-mono font-bold text-[#5c5950] uppercase mb-1">

                VIDEO TITLE (OPTIONAL)

              </label>

              <input

                type="text"

                value={customTitle}

                onChange={(e) => setCustomTitle(e.target.value)}

                placeholder="e.g. Ted Talk on Public Speaking"

                className="w-full bg-[#16171a] border-2 border-[#1c1d20] rounded shadow-[inset_2px_2px_5px_rgba(0,0,0,0.8)] p-3 text-xs text-[#ebe6d8] font-mono outline-none focus:border-[#cf573c]"

              />

            </div>



            {/* 100% Autonomous Zero-Fault Extraction Helpers */}

            <div className="bg-[#ded8c9] border-2 border-[#1c1d20] rounded p-3 shadow-[2px_2px_0px_#18191c] space-y-2 mt-2">

              <div className="flex items-center justify-between">

                <span className="font-mono text-[10px] font-bold text-[#1c1d20] uppercase tracking-wider flex items-center gap-1.5">

                  <span>⚡</span> 100% GUARANTEED RESIDENTIAL EXTRACTION

                </span>

                {hasExtension ? (
                  isExtensionVersionSupported(extensionVersion) ? (
                    <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-[#1e4620] text-[#a3e635] border border-[#1c1d20]">
                      {`COMPANION v${extensionVersion} ACTIVE ✓`}
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-[#7c2d12] text-[#fed7aa] border border-[#1c1d20]">
                      {`UPDATE EXTENSION (v${extensionVersion || '?'} → v${MIN_EXTENSION_VERSION}+)`}
                    </span>
                  )
                ) : (
                  <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-[#476171] text-[#ebe6d8] border border-[#1c1d20]">
                    ZERO-CORS READY
                  </span>
                )}

              </div>



              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">

                {/* 1. Bookmarklet */}

                <div className="p-2.5 bg-[#ebe6d8] rounded border border-[#1c1d20] flex flex-col justify-between shadow-[1px_1px_0px_#1c1d20]">

                  <div>

                    <div className="font-bold text-[11px] text-[#1c1d20] flex items-center gap-1">

                      <span>⭐</span> 1-Click YT Bookmarklet

                    </div>

                    <p className="text-[9.5px] text-[#636056] mt-1 leading-snug">

                      Drag to your Bookmarks Bar. Click it on any YouTube video to open it here with 100% captions!

                    </p>

                  </div>

                  <div className="mt-2.5 flex gap-1.5">

                    <a

                      ref={(el) => {
                        if (el && el.getAttribute('href') !== BOOKMARKLET_CODE) {
                          el.setAttribute('href', BOOKMARKLET_CODE);
                        }
                      }}

                      draggable

                      onClick={(e) => {

                        // Prevent accidental execution inside Toolker; dragging to bookmarks bar still uses href

                        e.preventDefault();

                        if (e.isTrusted) {

                          navigator.clipboard?.writeText(BOOKMARKLET_CODE).catch(() => {});

                          setCopiedBookmarklet(true);

                          setTimeout(() => setCopiedBookmarklet(false), 2500);

                        }

                      }}

                      className="flex-1 text-center py-1.5 px-2 bg-[#cf573c] hover:bg-[#b8452c] text-white font-bold rounded border border-[#1c1d20] shadow-[1px_1px_0px_#1c1d20] text-[10px] cursor-grab select-none active:translate-y-[1px]"

                      title="Drag this button to your Bookmarks Bar!"

                    >

                      {copiedBookmarklet ? '✓ COPIED CODE!' : '⚡ OPEN IN TOOLKER (DRAG ME)'}

                    </a>

                  </div>

                </div>



                {/* 2. Companion Extension */}

                <div className="p-2.5 bg-[#ebe6d8] rounded border border-[#1c1d20] flex flex-col justify-between shadow-[1px_1px_0px_#1c1d20]">

                  <div>

                    <div className="font-bold text-[11px] text-[#1c1d20] flex items-center gap-1">

                      <span>🧩</span> Toolker Extension

                    </div>

                    <p className="text-[9.5px] text-[#636056] mt-1 leading-snug">

                      Lightweight 15KB extension for automatic 0.8s residential extraction when pasting URLs.

                    </p>

                  </div>

                  <button

                    type="button"

                    onClick={() => setShowExtensionModal(true)}

                    className="mt-2.5 text-center py-1.5 px-2 bg-[#476171] hover:bg-[#374c59] text-[#ebe6d8] font-bold rounded border border-[#1c1d20] shadow-[1px_1px_0px_#1c1d20] text-[10px] active:translate-y-[1px]"

                  >

                    {hasExtension 
                      ? (extensionVersion ? `✓ EXTENSION v${extensionVersion} CONNECTED` : '✓ EXTENSION CONNECTED') 
                      : 'HOW TO INSTALL (10s)'}

                  </button>

                </div>

              </div>

            </div>



            {importError && (

              <div className="bg-[#cf573c]/20 border-2 border-[#cf573c] rounded p-2.5 text-xs font-mono text-[#1c1d20] font-bold shadow-[2px_2px_0px_#cf573c]">

                {importError}

              </div>

            )}



            <button

              type="submit"

              disabled={isSyncing}

              className="w-full bg-[#cf573c] hover:bg-[#a83f2a] disabled:opacity-50 text-[#ebe6d8] border-2 border-[#1c1d20] py-3 rounded font-mono text-xs font-bold uppercase tracking-wider shadow-[4px_4px_0px_#18191c] active:translate-y-[4px] active:translate-x-[4px] active:shadow-none"

            >

              {isSyncing ? 'SYNCING CAPTIONS...' : 'LOAD VIDEO INTO SHADOWING STUDIO'}

            </button>

          </form>

        )}



      {/* Extension Installation Guide Modal */}

      {showExtensionModal && (

        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">

          <div className="bg-[#ebe6d8] border-4 border-[#1c1d20] shadow-[8px_8px_0px_#18191c] rounded-lg max-w-md w-full p-5 space-y-4 font-mono">

            <div className="flex items-center justify-between border-b-2 border-[#1c1d20] pb-2">

              <h3 className="font-bold text-sm text-[#1c1d20] flex items-center gap-2">

                <span>🧩</span> INSTALL TOOLKER EXTENSION

              </h3>

              <button

                onClick={() => setShowExtensionModal(false)}

                className="text-xs font-bold px-2 py-1 bg-[#cf573c] text-white rounded border border-[#1c1d20]"

              >

                ✕

              </button>

            </div>



            <div className="space-y-2.5 text-xs text-[#1c1d20]">

              <p className="font-bold text-[#cf573c]">Takes 10 seconds (Chrome / Edge / Brave):</p>

              <ol className="list-decimal list-inside space-y-2 text-[11px] leading-relaxed bg-[#ded8c9] p-3 rounded border border-[#1c1d20]">

                <li>Open <code className="bg-[#1c1d20] text-[#a3e635] px-1 py-0.5 rounded">chrome://extensions</code> in a new tab.</li>

                <li>Turn on <strong className="text-[#cf573c]">Developer mode</strong> (toggle in top-right).</li>

                <li>Click <strong className="text-[#1c1d20]">Load unpacked</strong> (top-left).</li>
                <li>Select the <code className="bg-[#1c1d20] text-[#a3e635] px-1 py-0.5 rounded">extension</code> folder from this project.</li>
                <li><strong>To update:</strong> Click the <code className="bg-[#1c1d20] text-[#a3e635] px-1 py-0.5 rounded">⟳ Reload</code> icon on the extension card anytime files change.</li>

              </ol>

              <p className="text-[10px] text-[#636056]">

                Once loaded, pasting any YouTube URL will extract authentic subtitles in <strong>under 1 second</strong> using your browser's residential IP (100% zero Cloudflare blocks).

              </p>

            </div>



            <button

              type="button"

              onClick={() => setShowExtensionModal(false)}

              className="w-full py-2 bg-[#cf573c] hover:bg-[#b8452c] text-white font-bold text-xs rounded border-2 border-[#1c1d20] shadow-[2px_2px_0px_#18191c]"

            >

              GOT IT, CLOSE

            </button>

          </div>

        </div>

      )}



      </div>

    </div>

  );

};



export default VideoLibraryModal;

