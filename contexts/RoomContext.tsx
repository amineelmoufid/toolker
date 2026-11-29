import React, { createContext, useContext, useEffect, useState, useRef, useMemo } from 'react';
import Peer, { DataConnection } from 'peerjs';
import { 
  syncRoomClip, 
  syncRoomAudio, 
  subscribeToRoomData, 
  getStoredUserId, 
  killRoomInFirebase, 
  checkIsRoomKilled,
  setRoomHost,
  getRoomHost,
  sendRoomChatMessage,
  syncRoomDictation,
  subscribeToRoomDictation,
  syncRoomShadowState,
  subscribeToRoomShadowState,
  broadcastRoomActionToFirebase,
  subscribeToRoomActions,
  RoomBroadcastAction,
  syncRoomPlayback,
  subscribeToRoomPlayback,
  RoomPlaybackState,
  calculateAuthoritativeTime,
  subscribeToRoomUserAudios,
  registerRoomMember,
  unregisterRoomMember,
  subscribeToRoomMembers,
  RoomMember,
  RoomRecordingState,
  syncRoomRecordingState,
  subscribeToRoomRecordingState,
  RoomAudioPlayStatus,
  syncRoomAudioPlayStatus,
  subscribeToRoomAudioPlayStatus
} from '../services/firebase';

export function getRoomIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  // 1. Check window.location.search (?room=XYZ)
  const searchParams = new URLSearchParams(window.location.search);
  const fromSearch = searchParams.get('room');
  if (fromSearch) return fromSearch;

  // 2. Check window.location.hash (#shadowing?room=XYZ or #room=XYZ)
  const hash = window.location.hash || '';
  if (hash.includes('?')) {
    const hashQuery = hash.split('?')[1];
    const hashParams = new URLSearchParams(hashQuery);
    const fromHashQuery = hashParams.get('room');
    if (fromHashQuery) return fromHashQuery;
  } else if (hash.includes('room=')) {
    const clean = hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(clean);
    const fromClean = hashParams.get('room');
    if (fromClean) return fromClean;
  }
  return null;
}

export type RoomAction = {
  type: 'PLAY' | 'PAUSE' | 'SEEK' | 'PLAYHEAD_PULSE' | 'AUDIO_SYNC' | 'SYNC_SENTENCE' | 'SYNC_VIDEO' | 'CHAT_MESSAGE' | 'SYNC_DICTATION' | 'SYNC_CAPTION' | 'TOGGLE_LINE_BY_LINE' | 'LINE_BOUNDARY_PAUSE' | 'SYNC_PLAYBACK' | 'ROOM_KILLED' | 'USER_JOINED' | 'PARTNER_RECORDING_STATE' | 'AUDIO_PLAY_STATUS' | 'TOGGLE_DICTATION' | 'SET_TEMPO';
  payload?: any;
};

export type ConnectionTelemetry = 'none' | 'p2p' | 'cloud' | 'both';

export interface RoomMemberInfo {
  id: string;
  name: string;
  isHost: boolean;
  isSelf: boolean;
}

interface RoomContextProps {
  roomId: string | null;
  peerId: string;
  remotePeerId: string | null;
  isConnected: boolean;
  isHost: boolean;
  connectionType: ConnectionTelemetry;
  createRoom: (initialClip?: any) => string;
  connectToRoom: (id: string) => void;
  disconnectRoom: () => void;
  leaveRoom: () => void;
  killRoom: () => Promise<void>;
  broadcastAction: (action: RoomAction) => void;
  syncClip: (clip: any) => void;
  syncAudio: (audioBase64: string, duration?: number) => void;
  syncDictation: (lesson: any) => void;
  syncPlayback: (state: Partial<RoomPlaybackState>) => void;
  lastAction: RoomAction | null;
  syncedClip: any | null;
  syncedDictation: any | null;
  syncedPlayback: RoomPlaybackState | null;
  roomMembers: RoomMemberInfo[];
  activeUserCount: number;
  partnerRecording: RoomRecordingState | null;
  partnerAudioStatus: RoomAudioPlayStatus | null;
  syncRecordingState: (isRecording: boolean) => void;
  syncAudioPlayStatus: (isPlaying: boolean, progress: number, duration?: number, startTime?: number) => void;
}

const RoomContext = createContext<RoomContextProps | undefined>(undefined);

export const RoomProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [peerId, setPeerId] = useState<string>('');
  const [remotePeerId, setRemotePeerId] = useState<string | null>(null);
  const [roomId, setRoomId] = useState<string | null>(() => {
    return getRoomIdFromUrl();
  });
  const [isPeerConnected, setIsPeerConnected] = useState(false);
  const [isFirebaseConnected, setIsFirebaseConnected] = useState(false);
  const [isHost, setIsHost] = useState<boolean>(() => {
    const rId = getRoomIdFromUrl();
    if (!rId) return false;
    return localStorage.getItem(`toolker_host_room_${rId}`) === 'true';
  });
  const [lastAction, setLastAction] = useState<RoomAction | null>(null);
  const [syncedClip, setSyncedClip] = useState<any | null>(null);
  const [syncedDictation, setSyncedDictation] = useState<any | null>(null);
  const [syncedPlayback, setSyncedPlayback] = useState<RoomPlaybackState | null>(null);
  const [membersMap, setMembersMap] = useState<Record<string, { id: string; name: string; isHost?: boolean }>>({});
  const [partnerRecording, setPartnerRecording] = useState<RoomRecordingState | null>(null);
  const [partnerAudioStatus, setPartnerAudioStatus] = useState<RoomAudioPlayStatus | null>(null);
  const lastAudioStatusBroadcastRef = useRef<number>(0);
  
  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const lastAudioTimestampRef = useRef<number>(0);
  const lastShadowTimestampRef = useRef<number>(0);
  const processedAudioFingerprintsRef = useRef<Map<string, number>>(new Map());

  const getAudioFingerprint = (audioPayload: any): string => {
    if (!audioPayload) return '';
    if (typeof audioPayload === 'string') {
      return audioPayload.slice(0, 32) + '_' + audioPayload.slice(-32);
    }
    const b64 = audioPayload.audioBase64 || audioPayload.audio || '';
    return (b64.slice(0, 32) + '_' + b64.slice(-32));
  };

  // Presence & Member Registration in Firebase Realtime Database
  useEffect(() => {
    if (!roomId) {
      setMembersMap({});
      return;
    }
    const myId = getStoredUserId();
    const storedName = localStorage.getItem('toolker_device_username') || '';
    const myName = (storedName && storedName.trim()) ? storedName.trim() : `User ${myId.slice(-4).toUpperCase()}`;
    
    registerRoomMember(roomId, {
      id: myId,
      name: myName,
      isHost: isHost
    });

    const unsubscribe = subscribeToRoomMembers(roomId, (remoteMembers) => {
      setMembersMap(remoteMembers || {});
    });

    return () => {
      unregisterRoomMember(roomId, myId);
      unsubscribe();
    };
  }, [roomId, isHost]);

  // Unique session ID for each tab/device to prevent self-echo and allow multi-tab testing
  const tabSessionIdRef = useRef<string>(
    'tab_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now()
  );
  // Dedup set for dual-rail delivery (Firebase + WebRTC P2P)
  const processedActionIdsRef = useRef<Set<string>>(new Set());

  // Universal handler for incoming actions from either Firebase or WebRTC P2P
  const handleIncomingAction = (action: any) => {
    if (!action || !action.type) return;
    const mySenderId = tabSessionIdRef.current;
    if (action.senderId && (action.senderId === mySenderId || (peerId && action.senderId === peerId))) {
      return; // Ignore our own actions/echoes
    }
    if (action.actionId) {
      if (processedActionIdsRef.current.has(action.actionId)) {
        return; // Already processed via other rail
      }
      processedActionIdsRef.current.add(action.actionId);
      if (processedActionIdsRef.current.size > 300) {
        const arr = Array.from(processedActionIdsRef.current);
        processedActionIdsRef.current = new Set(arr.slice(arr.length - 150));
      }
    }

    if (action.type === 'ROOM_KILLED') {
      disconnectRoom();
      const newUrl = new URL(window.location.origin + window.location.pathname);
      window.history.pushState({}, '', newUrl.toString());
      alert("⚠ ROOM TERMINATED // The room creator has killed this session.");
      return;
    }
    if (action.type === 'SYNC_DICTATION') {
      setSyncedDictation(action.payload);
    }
    if (action.type === 'SYNC_VIDEO') {
      setSyncedClip(action.payload);
    }
    if (action.type === 'PARTNER_RECORDING_STATE') {
      setPartnerRecording(action.payload);
    }
    if (action.type === 'AUDIO_PLAY_STATUS') {
      setPartnerAudioStatus(action.payload);
    }
    if (action.type === 'AUDIO_SYNC') {
      const fingerprint = getAudioFingerprint(action.payload);
      const now = Date.now();
      const lastSeen = processedAudioFingerprintsRef.current.get(fingerprint);
      if (lastSeen && (now - lastSeen) < 15000) {
        return; // Ignore duplicate audio arriving via secondary rail
      }
      processedAudioFingerprintsRef.current.set(fingerprint, now);
      lastAudioTimestampRef.current = Math.max(lastAudioTimestampRef.current, action.timestamp || now);
    }
    setLastAction(action as RoomAction);
  };

  // Initialize PeerJS for direct WebRTC with Google STUN servers for robust NAT traversal
  useEffect(() => {
    const peer = new Peer({
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' }
        ]
      }
    });
    
    peer.on('open', (id) => {
      setPeerId(id);
    });

    peer.on('connection', (conn) => {
      setupConnection(conn);
    });

    peer.on('error', (err) => {
      console.warn('PeerJS connection notice:', err);
    });

    peerRef.current = peer;

    return () => {
      peer.destroy();
    };
  }, []);

  // Check host status when roomId changes
  useEffect(() => {
    if (!roomId) {
      setIsHost(false);
      return;
    }
    const myId = getStoredUserId();
    const storedHostFlag = localStorage.getItem(`toolker_host_room_${roomId}`) === 'true';
    if (storedHostFlag) {
      setIsHost(true);
      return;
    }
    getRoomHost(roomId).then(hostId => {
      if (hostId && hostId === myId) {
        setIsHost(true);
        localStorage.setItem(`toolker_host_room_${roomId}`, 'true');
      } else {
        setIsHost(false);
      }
    });
  }, [roomId]);

  // Listen to Firebase room updates for instant 100% reliable state sync
  useEffect(() => {
    if (!roomId) {
      setIsFirebaseConnected(false);
      return;
    }

    setIsFirebaseConnected(true);
    const unsubscribeData = subscribeToRoomData(roomId, (data) => {
      if (!data) return;

      // Check if room was killed
      if (data.killed === true) {
        disconnectRoom();
        const newUrl = new URL(window.location.origin + window.location.pathname);
        window.history.pushState({}, '', newUrl.toString());
        alert("⚠ ROOM TERMINATED // This shared link has been killed and can never be used again.");
        return;
      }

      // 1. Synchronize Video / Clip
      if (data.clip) {
        setSyncedClip(data.clip);
        setLastAction({ type: 'SYNC_VIDEO', payload: data.clip });
      }

      // 2. Synchronize Shadow Audio (from latestAudio)
      if (data.latestAudio) {
        const { audioBase64, senderId, timestamp, duration } = data.latestAudio;
        const mySenderId = tabSessionIdRef.current;
        const myUserId = getStoredUserId();
        const isSelf = senderId === mySenderId || senderId === myUserId || (peerId && senderId === peerId);
        
        if (!isSelf && timestamp > lastAudioTimestampRef.current) {
          const actualB64 = typeof audioBase64 === 'string' ? audioBase64 : (audioBase64?.audioBase64 || '');
          const actualDur = duration || (typeof audioBase64 === 'object' ? audioBase64?.duration : undefined);
          const fingerprint = getAudioFingerprint(actualB64);
          const now = Date.now();
          const lastSeen = processedAudioFingerprintsRef.current.get(fingerprint);

          if (!lastSeen || (now - lastSeen) >= 15000) {
            processedAudioFingerprintsRef.current.set(fingerprint, now);
            lastAudioTimestampRef.current = timestamp;
            setLastAction({ 
              type: 'AUDIO_SYNC', 
              payload: { audioBase64: actualB64, duration: actualDur } 
            });
          } else {
            lastAudioTimestampRef.current = Math.max(lastAudioTimestampRef.current, timestamp);
          }
        }
      }
    });

    // 2b. Synchronize User-Specific Shadow Audio Rail (Never overwrites across partners)
    const unsubscribeUserAudios = subscribeToRoomUserAudios(roomId, (userAudios) => {
      if (!userAudios) return;
      const mySenderId = tabSessionIdRef.current;
      const myUserId = getStoredUserId();

      // Find newest audio from any partner in the room
      let newestPartnerAudio: { audioBase64: any; timestamp: number; duration?: number } | null = null;
      for (const [sId, entry] of Object.entries(userAudios)) {
        const isSelf = sId === mySenderId || sId === myUserId || (peerId && sId === peerId);
        if (!isSelf && entry && entry.audioBase64) {
          if (!newestPartnerAudio || entry.timestamp > newestPartnerAudio.timestamp) {
            newestPartnerAudio = entry as any;
          }
        }
      }

      if (newestPartnerAudio && newestPartnerAudio.timestamp > lastAudioTimestampRef.current) {
        const actualB64 = typeof newestPartnerAudio.audioBase64 === 'string' 
          ? newestPartnerAudio.audioBase64 
          : (newestPartnerAudio.audioBase64?.audioBase64 || '');
        const actualDur = newestPartnerAudio.duration || (typeof newestPartnerAudio.audioBase64 === 'object' ? newestPartnerAudio.audioBase64?.duration : undefined);
        const fingerprint = getAudioFingerprint(actualB64);
        const now = Date.now();
        const lastSeen = processedAudioFingerprintsRef.current.get(fingerprint);

        if (!lastSeen || (now - lastSeen) >= 15000) {
          processedAudioFingerprintsRef.current.set(fingerprint, now);
          lastAudioTimestampRef.current = newestPartnerAudio.timestamp;
          setLastAction({ 
            type: 'AUDIO_SYNC', 
            payload: { audioBase64: actualB64, duration: actualDur } 
          });
        } else {
          lastAudioTimestampRef.current = Math.max(lastAudioTimestampRef.current, newestPartnerAudio.timestamp);
        }
      }
    });

    // 3. Synchronize Dictation
    const unsubscribeDictation = subscribeToRoomDictation(roomId, (dictationData) => {
      if (dictationData) {
        setSyncedDictation(dictationData);
        setLastAction({ type: 'SYNC_DICTATION', payload: dictationData });
      }
    });

    // 4. Synchronize all Real-Time Room Actions (Guaranteed Delivery Rail)
    const unsubscribeActions = subscribeToRoomActions(roomId, (remoteAction) => {
      handleIncomingAction(remoteAction);
    });

    // 5. Authoritative Living Playback State (Living Clock, Captions, Line-by-Line, Tempo)
    const unsubscribePlayback = subscribeToRoomPlayback(roomId, (playbackData) => {
      if (!playbackData) return;
      const myId = tabSessionIdRef.current;
      if (playbackData.senderId === myId) return; // Do not process our own echo
      setSyncedPlayback(playbackData);
      setLastAction({ type: 'SYNC_PLAYBACK', payload: playbackData });
    });

    // 6. Dedicated Real-Time Recording State Rail (Never overwritten by playback or pulses)
    const unsubscribeRecording = subscribeToRoomRecordingState(roomId, (recState) => {
      if (!recState) {
        setPartnerRecording(null);
        return;
      }
      const mySenderId = tabSessionIdRef.current;
      if (recState.senderId === mySenderId) return; // Do not process our own echo
      setPartnerRecording(recState);
      setLastAction({ type: 'PARTNER_RECORDING_STATE', payload: recState });
    });

    // 7. Dedicated Real-Time Audio Play Status Rail (Smooth circular timeline ring)
    const unsubscribeAudioStatus = subscribeToRoomAudioPlayStatus(roomId, (audioStat) => {
      if (!audioStat) {
        setPartnerAudioStatus(null);
        return;
      }
      const mySenderId = tabSessionIdRef.current;
      if (audioStat.senderId === mySenderId) return; // Do not process our own echo
      setPartnerAudioStatus(audioStat);
      setLastAction({ type: 'AUDIO_PLAY_STATUS', payload: audioStat });
    });

    return () => {
      unsubscribeData();
      unsubscribeUserAudios();
      unsubscribeDictation();
      unsubscribeActions();
      unsubscribePlayback();
      unsubscribeRecording();
      unsubscribeAudioStatus();
    };
  }, [roomId, peerId]);

  // Auto-connect WebRTC PeerJS if room ID matches peer
  useEffect(() => {
    if (roomId && peerId && !isPeerConnected && remotePeerId !== roomId && roomId !== peerId) {
      connectToPeer(roomId);
    }
  }, [roomId, peerId, isPeerConnected, remotePeerId]);

  const setupConnection = (conn: DataConnection) => {
    if (connRef.current) {
      connRef.current.close();
    }

    connRef.current = conn;
    
    conn.on('open', () => {
      setRemotePeerId(conn.peer);
      setIsPeerConnected(true);
    });

    conn.on('data', (data: any) => {
      handleIncomingAction(data);
    });

    conn.on('close', () => {
      setRemotePeerId(null);
      setIsPeerConnected(false);
      connRef.current = null;
    });
    
    conn.on('error', (err) => {
      console.warn('Peer connection notice:', err);
      setRemotePeerId(null);
      setIsPeerConnected(false);
      connRef.current = null;
    });
  };

  const connectToPeer = (id: string) => {
    if (!peerRef.current) return;
    try {
      const conn = peerRef.current.connect(id);
      setupConnection(conn);
    } catch (e) {
      console.warn("Could not connect to WebRTC peer, falling back to Firebase:", e);
    }
  };

  const connectToRoom = async (id: string) => {
    if (!id) return;
    const isKilled = await checkIsRoomKilled(id);
    if (isKilled) {
      alert("⚠ ROOM TERMINATED // This shared link was killed and cannot be accessed.");
      const newUrl = new URL(window.location.origin + window.location.pathname);
      window.history.pushState({}, '', newUrl.toString());
      setRoomId(null);
      return;
    }
    setRoomId(id);
    connectToPeer(id);

    // Announce join to pause room and notify partner
    const myId = getStoredUserId();
    const storedName = localStorage.getItem('toolker_device_username') || '';
    const myName = (storedName && storedName.trim()) ? storedName.trim() : `User ${myId.slice(-4).toUpperCase()}`;
    broadcastRoomActionToFirebase(id, {
      actionId: 'act_' + Math.random().toString(36).substring(2, 9),
      type: 'USER_JOINED',
      payload: { userId: myId, userName: myName, timestamp: Date.now() },
      senderId: tabSessionIdRef.current,
      timestamp: Date.now()
    });
    // Immediately pause room on newcomer entry
    syncRoomPlayback(id, { isPlaying: false });
  };

  const createRoom = (initialClip?: any): string => {
    // Generate clean, deterministic, isolated room ID: e.g. room_1732524_a9b2c3
    const randomSuffix = Math.random().toString(36).substring(2, 8);
    const newRoomId = `room_${Date.now().toString(36)}_${randomSuffix}`;
    const myId = getStoredUserId();
    
    setRoomId(newRoomId);
    setIsHost(true);
    localStorage.setItem(`toolker_host_room_${newRoomId}`, 'true');
    setRoomHost(newRoomId, myId).catch(err => console.warn('Could not record room host:', err));
    
    // Update browser URL query param
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('room', newRoomId);
      window.history.pushState({}, '', url.toString());
    } catch (_) {}

    if (initialClip) {
      syncRoomClip(newRoomId, initialClip);
    }

    return newRoomId;
  };

  const disconnectRoom = () => {
    if (connRef.current) {
      connRef.current.close();
      connRef.current = null;
    }
    setRemotePeerId(null);
    setIsPeerConnected(false);
    setRoomId(null);
    setIsHost(false);
    setSyncedClip(null);
    setSyncedDictation(null);
    setSyncedPlayback(null);
  };

  const leaveRoom = () => {
    disconnectRoom();
    const newUrl = new URL(window.location.origin + window.location.pathname);
    window.history.pushState({}, '', newUrl.toString());
  };

  const killRoom = async () => {
    const activeId = roomId;
    if (!activeId) return;

    // 1. Broadcast termination to peer
    if (connRef.current && isPeerConnected) {
      try {
        connRef.current.send({ type: 'ROOM_KILLED', payload: { roomId: activeId } });
      } catch (_) {}
    }

    // 2. Mark permanently killed in Firebase
    await killRoomInFirebase(activeId);

    // 3. Disconnect local state & clean URL
    disconnectRoom();
    const newUrl = new URL(window.location.origin + window.location.pathname);
    window.history.pushState({}, '', newUrl.toString());
  };

  const syncClip = (clip: any) => {
    if (!clip) return;
    if (roomId) {
      syncRoomClip(roomId, clip);
    }
    if (connRef.current && isPeerConnected) {
      connRef.current.send({ type: 'SYNC_VIDEO', payload: clip });
    }
  };

  const syncAudio = (audioBase64: string, duration?: number) => {
    if (!roomId || !audioBase64) return;
    const mySenderId = tabSessionIdRef.current;
    const storedName = localStorage.getItem('toolker_device_username') || '';
    const myName = (storedName && storedName.trim()) ? storedName.trim() : 'Partner';
    syncRoomAudio(roomId, audioBase64, mySenderId, myName, duration);
  };

  const syncDictation = (lesson: any) => {
    if (!lesson) return;
    if (roomId) {
      syncRoomDictation(roomId, lesson);
    }
    if (connRef.current && isPeerConnected) {
      connRef.current.send({ type: 'SYNC_DICTATION', payload: lesson });
    }
  };

  const syncPlayback = (state: Partial<RoomPlaybackState>) => {
    if (!roomId) return;
    const senderId = tabSessionIdRef.current;
    syncRoomPlayback(roomId, {
      ...state,
      senderId
    });
  };

  const syncRecordingState = (isRecording: boolean) => {
    if (!roomId) return;
    const senderId = tabSessionIdRef.current;
    const myUserId = getStoredUserId();
    const payload: RoomRecordingState = {
      isRecording,
      senderId,
      userId: myUserId,
      timestamp: Date.now()
    };
    syncRoomRecordingState(roomId, payload);
    if (connRef.current && isPeerConnected) {
      try {
        connRef.current.send({ type: 'PARTNER_RECORDING_STATE', payload });
      } catch (_) {}
    }
  };

  const syncAudioPlayStatus = (isPlaying: boolean, progress: number, duration?: number, startTime?: number) => {
    if (!roomId) return;
    const senderId = tabSessionIdRef.current;
    const payload: RoomAudioPlayStatus = {
      isPlaying,
      progress,
      senderId,
      startTime: startTime || Date.now(),
      duration: (duration && duration > 0) ? duration : 3.0,
      timestamp: Date.now()
    };
    syncRoomAudioPlayStatus(roomId, payload);
    if (connRef.current && isPeerConnected) {
      try {
        connRef.current.send({ type: 'AUDIO_PLAY_STATUS', payload });
      } catch (_) {}
    }
  };

  const broadcastAction = (action: RoomAction) => {
    const actionId = 'act_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
    const senderId = tabSessionIdRef.current;
    const fullAction = {
      ...action,
      actionId,
      senderId,
      timestamp: Date.now()
    };

    // Mark locally as processed so we never process our own echo
    processedActionIdsRef.current.add(actionId);

    // 1. Broadcast to Firebase real-time action rail & update living playback state
    if (roomId) {
      broadcastRoomActionToFirebase(roomId, fullAction as any);

      if (action.type === 'AUDIO_SYNC') {
        const audioBase64 = typeof action.payload === 'string' 
          ? action.payload 
          : (action.payload?.audioBase64 || action.payload?.audio);
        const audioDuration = typeof action.payload === 'object' 
          ? action.payload?.duration 
          : undefined;
        const storedName = localStorage.getItem('toolker_device_username') || '';
        const myName = (storedName && storedName.trim()) ? storedName.trim() : 'Partner';
        syncRoomAudio(roomId, audioBase64, senderId, myName, audioDuration);
      } else if (action.type === 'SYNC_VIDEO') {
        syncRoomClip(roomId, action.payload);
      } else if (action.type === 'SYNC_DICTATION') {
        syncRoomDictation(roomId, action.payload);
      } else if (action.type === 'CHAT_MESSAGE') {
        sendRoomChatMessage(roomId, action.payload);
      } else if (action.type === 'SYNC_CAPTION') {
        syncRoomPlayback(roomId, {
          activeLineId: action.payload?.lineId,
          time: action.payload?.start,
          isPlaying: true,
          actionId,
          senderId
        });
      } else if (action.type === 'TOGGLE_LINE_BY_LINE') {
        syncRoomPlayback(roomId, {
          lineByLine: action.payload?.enabled,
          actionId,
          senderId
        });
      } else if (action.type === 'PLAY') {
        syncRoomPlayback(roomId, {
          time: action.payload?.time,
          isPlaying: true,
          actionId,
          senderId
        });
      } else if (action.type === 'PAUSE') {
        syncRoomPlayback(roomId, {
          time: action.payload?.time,
          isPlaying: false,
          actionId,
          senderId
        });
      } else if (action.type === 'SEEK') {
        syncRoomPlayback(roomId, {
          time: action.payload?.time,
          actionId,
          senderId
        });
      } else if (action.type === 'LINE_BOUNDARY_PAUSE') {
        syncRoomPlayback(roomId, {
          time: action.payload?.time,
          activeLineId: action.payload?.lineId,
          isPlaying: false,
          actionId,
          senderId
        });
      }
    }

    // 2. Also send via WebRTC peer data connection for sub-millisecond P2P
    if (connRef.current && isPeerConnected) {
      try {
        connRef.current.send(fullAction);
      } catch (e) {
        console.warn("PeerJS send failed:", e);
      }
    }
  };

  const isConnected = !!roomId && (isFirebaseConnected || isPeerConnected);

  const connectionType: ConnectionTelemetry = 
    isPeerConnected && isFirebaseConnected ? 'both' :
    isPeerConnected ? 'p2p' :
    isFirebaseConnected ? 'cloud' : 'none';

  const roomMembers = useMemo<RoomMemberInfo[]>(() => {
    const myId = getStoredUserId();
    const storedName = localStorage.getItem('toolker_device_username') || '';
    const myName = (storedName && storedName.trim()) ? storedName.trim() : `User ${myId.slice(-4).toUpperCase()}`;

    const list: RoomMemberInfo[] = [];
    const seen = new Set<string>();

    for (const [id, m] of Object.entries(membersMap)) {
      if (m && m.name) {
        seen.add(id);
        list.push({
          id,
          name: m.name,
          isHost: Boolean(m.isHost),
          isSelf: id === myId
        });
      }
    }

    if (roomId && !seen.has(myId)) {
      list.unshift({
        id: myId,
        name: myName,
        isHost: isHost,
        isSelf: true
      });
      seen.add(myId);
    }

    if (remotePeerId && !seen.has(remotePeerId)) {
      list.push({
        id: remotePeerId,
        name: 'Partner',
        isHost: false,
        isSelf: false
      });
    }

    return list;
  }, [membersMap, roomId, isHost, remotePeerId]);

  const activeUserCount = useMemo(() => {
    if (!roomId) return 1;
    return Math.max(roomMembers.length, isConnected ? 2 : 1);
  }, [roomId, roomMembers.length, isConnected]);

  return (
    <RoomContext.Provider value={{ 
      roomId,
      peerId, 
      remotePeerId, 
      isConnected, 
      isHost,
      connectionType,
      createRoom,
      connectToRoom, 
      disconnectRoom,
      leaveRoom,
      killRoom, 
      broadcastAction, 
      syncClip,
      syncAudio,
      syncDictation,
      syncPlayback,
      lastAction,
      syncedClip,
      syncedDictation,
      syncedPlayback,
      roomMembers,
      activeUserCount,
      partnerRecording,
      partnerAudioStatus,
      syncRecordingState,
      syncAudioPlayStatus
    }}>
      {children}
    </RoomContext.Provider>
  );
};

export const useRoom = () => {
  const context = useContext(RoomContext);
  if (!context) {
    throw new Error('useRoom must be used within a RoomProvider');
  }
  return context;
};
