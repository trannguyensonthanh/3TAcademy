import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Grid,
  Hand,
  Heart,
  HelpCircle,
  LogOut,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Play,
  PlayCircle,
  Radio,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Square,
  Trash2,
  UserPlus,
  UserX,
  Users,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  Room,
  RoomEvent,
  Track,
  type Participant,
  type RemoteTrack,
  type RemoteTrackPublication,
} from 'livekit-client';
import { useAcademy } from '../context/AcademyContext';
import { AvatarWithFallback } from '../components/BotanicalStickers';
import {
  LiveKitClassroomStage,
  LocalMediaStreamView,
  type AttachedRemoteTrackItem,
} from '../components/LiveKitClassroomStage';
import {
  learningApi,
  type LiveHandRaiseItem,
  type LiveParticipantItem,
  type LiveReactionPayload,
  type LiveRecordingState,
  type LiveRoomRuntimeState,
  type LiveSessionChatMessage,
  type LiveSessionRoomPayload,
} from '../services/learning.api';
import { teachApi } from '../services/teach.api';
import { ApiHttpError } from '../services/apiClient';

interface LiveQuestionItem {
  id: string;
  author: string;
  time: string;
  question: string;
  votes: number;
  answeredByInstructor?: boolean;
}

interface FloatingReaction {
  id: string;
  senderName: string;
  label: string;
  leftPct: number;
}

interface PendingRecordingDraft {
  blob: Blob;
  previewUrl: string;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
}

const DEFAULT_ROOM_STATE: LiveRoomRuntimeState = {
  raisedHands: [],
  recentReactions: [],
  questionVotes: {},
  mutedIdentities: [],
  kickedIdentities: [],
  activeParticipants: [],
  recording: {
    isRecording: false,
  },
  hostBroadcast: {
    activeSlideLabel: '',
    liveTopicNote: '',
    updatedAt: '',
  },
};

const formatDurationClock = (seconds: number): string => {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

export const LivestreamClassView: React.FC<{
  sessionId: string;
  isGuestEntry?: boolean;
}> = ({ sessionId, isGuestEntry = false }) => {
  const { navigate, role, currentUser, updateSessionDetails } = useAcademy();

  const [roomData, setRoomData] = useState<LiveSessionRoomPayload | null>(null);
  const [roomLoading, setRoomLoading] = useState<boolean>(!isGuestEntry);
  const [roomError, setRoomError] = useState<{
    message: string;
    status?: number;
    code?: string;
    cohortName?: string;
    cohortCode?: string;
  } | null>(null);

  // Guest speaker entry mode (/live/guest)
  const [guestMode, setGuestMode] = useState<boolean>(isGuestEntry);
  const [joinedAsVerifiedGuest, setJoinedAsVerifiedGuest] = useState<boolean>(false);
  const [guestInviteToken, setGuestInviteToken] = useState<string>('');
  const [guestVerifyError, setGuestVerifyError] = useState<string | null>(null);
  const [isVerifyingGuest, setIsVerifyingGuest] = useState<boolean>(false);
  const [guestDisplayName, setGuestDisplayName] = useState<string>(
    currentUser?.fullName || ''
  );
  const [guestRoleHeadline, setGuestRoleHeadline] = useState<string>('');
  const [guestMeta, setGuestMeta] = useState<{
    sessionId: string;
    cohortId?: string;
    cohortName?: string;
    cohortCode?: string;
    sessionTitle: string;
    hostInstructorName: string;
    guestRoleLabel: string;
    livekit?: { roomName: string; token: string; serverUrl: string; enabled: boolean };
  } | null>(null);

  // Local Camera/Mic & Screen Share streams
  const localMediaStreamRef = useRef<MediaStream | null>(null);
  const localAudioStreamRef = useRef<MediaStream | null>(null);
  const screenShareStreamRef = useRef<MediaStream | null>(null);
  const guestVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioContainerRef = useRef<HTMLDivElement | null>(null);
  const livekitRoomRef = useRef<Room | null>(null);

  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [screenShareStream, setScreenShareStream] = useState<MediaStream | null>(null);
  const [webcamActive, setWebcamActive] = useState<boolean>(false);
  const [micOn, setMicOn] = useState<boolean>(false);
  const [camOn, setCamOn] = useState<boolean>(false);
  const [screenSharing, setScreenSharing] = useState<boolean>(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);

  // LiveKit remote stream & online participant tracking
  const [livekitConnected, setLivekitConnected] = useState<boolean>(false);
  const [livekitConnecting, setLivekitConnecting] = useState<boolean>(false);
  const [remoteVideoTracks, setRemoteVideoTracks] = useState<AttachedRemoteTrackItem[]>([]);
  const [livekitRemoteParticipants, setLivekitRemoteParticipants] = useState<
    LiveParticipantItem[]
  >([]);
  const [activeSpeakerIdentities, setActiveSpeakerIdentities] = useState<string[]>([]);

  // Native WebRTC peer-to-peer fallback streams (when LiveKit cloud is unreachable)
  const [hostWebRtcCameraStream, setHostWebRtcCameraStream] = useState<MediaStream | null>(null);
  const [hostWebRtcScreenStream, setHostWebRtcScreenStream] = useState<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const webRtcAudioConnectedRef = useRef<boolean>(false);

  // Stage mode toggle: STAGE (Màn hình chính) | GRID (Hiển thị lưới)
  const [stageViewMode, setStageViewMode] = useState<'STAGE' | 'GRID'>('STAGE');

  // Realtime collaboration state
  const [runtimeState, setRuntimeState] = useState<LiveRoomRuntimeState>(DEFAULT_ROOM_STATE);
  const hostMediaRef = useRef<LiveRoomRuntimeState['hostMedia']>(undefined);
  useEffect(() => {
    hostMediaRef.current = runtimeState.hostMedia;
  }, [runtimeState.hostMedia]);
  const [chatMessages, setChatMessages] = useState<LiveSessionChatMessage[]>([]);
  const [chatInput, setChatInput] = useState<string>('');
  const [qaList, setQaList] = useState<LiveQuestionItem[]>([]);
  const [newQaText, setNewQaText] = useState<string>('');
  const [floatingReactions, setFloatingReactions] = useState<FloatingReaction[]>([]);
  const [, setSseConnected] = useState<boolean>(false);

  // Right panel tabs: CHAT | QA | LIVE_SUMMARY | PARTICIPANTS
  const [rightTab, setRightTab] = useState<'CHAT' | 'QA' | 'LIVE_SUMMARY' | 'PARTICIPANTS'>('CHAT');
  const [lateJoinAiSummaryText, setLateJoinAiSummaryText] = useState<string | null>(null);
  const [isGeneratingSummary, setIsGeneratingSummary] = useState<boolean>(false);

  // Host session status & 2-step recording state (Record -> Stop -> Preview & Save/Discard)
  const [isUpdatingHostState, setIsUpdatingHostState] = useState<boolean>(false);
  const [isRecordingBusy, setIsRecordingBusy] = useState<boolean>(false);
  const [isUploadingRecording, setIsUploadingRecording] = useState<boolean>(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState<number>(0);
  const [pendingRecording, setPendingRecording] = useState<PendingRecordingDraft | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingStartMsRef = useRef<number>(0);

  const activeSessionId = guestMeta?.sessionId || roomData?.session?.id || sessionId;
  const activeSession = roomData?.session;
  const activeCohort = roomData?.cohort;
  const isHost = roomData
    ? Boolean(roomData.isHost)
    : role === 'INSTRUCTOR' || role === 'ADMIN';
  const sessionStatus = activeSession?.status || 'LIVE';

  const currentAccountId = currentUser?.id ? String(currentUser.id) : '';
  const handRaised = runtimeState.raisedHands.some(
    (h) => h.accountId === currentAccountId
  );

  const spawnFloatingReaction = useCallback((label: string, senderName: string, id?: string) => {
    const reactId = id || `${Date.now()}-${Math.random()}`;
    const leftPct = 15 + Math.floor(Math.random() * 65);
    setFloatingReactions((prev) => [
      ...prev.slice(-10),
      { id: reactId, label, senderName, leftPct },
    ]);
    window.setTimeout(() => {
      setFloatingReactions((prev) => prev.filter((r) => r.id !== reactId));
    }, 2400);
  }, []);

  const stopAllLocalMediaAndRoom = useCallback(() => {
    if (localMediaStreamRef.current) {
      localMediaStreamRef.current.getTracks().forEach((t) => t.stop());
      localMediaStreamRef.current = null;
    }
    if (localAudioStreamRef.current) {
      localAudioStreamRef.current.getTracks().forEach((t) => t.stop());
      localAudioStreamRef.current = null;
    }
    if (screenShareStreamRef.current) {
      screenShareStreamRef.current.getTracks().forEach((t) => t.stop());
      screenShareStreamRef.current = null;
    }
    if (livekitRoomRef.current) {
      void livekitRoomRef.current.disconnect();
      livekitRoomRef.current = null;
    }
    for (const pc of peerConnectionsRef.current.values()) {
      try {
        pc.close();
      } catch {
        // Ignore close error
      }
    }
    peerConnectionsRef.current.clear();
    webRtcAudioConnectedRef.current = false;
    setHostWebRtcCameraStream(null);
    setHostWebRtcScreenStream(null);
    setLocalVideoStream(null);
    setScreenShareStream(null);
    setWebcamActive(false);
    setCamOn(false);
    setMicOn(false);
    setScreenSharing(false);
  }, []);

  const loadRoom = useCallback(async () => {
    if (isGuestEntry && !joinedAsVerifiedGuest) {
      setRoomLoading(false);
      return;
    }
    setRoomLoading(true);
    setRoomError(null);
    try {
      const data = await learningApi.getLiveSessionRoom(sessionId);
      setRoomData(data);
      setRuntimeState(data.roomState ?? DEFAULT_ROOM_STATE);
      setChatMessages(data.chatMessages ?? []);
      setQaList(
        (data.discussions ?? []).map((d) => ({
          id: d.id,
          author: d.authorName || 'Học viên',
          time: d.timestampLabel || d.createdAt,
          question: d.questionTitle || d.questionBody,
          votes: d.votes ?? 1,
          answeredByInstructor: d.verifiedByStaff || d.isResolved,
        }))
      );
    } catch (err) {
      if (err instanceof ApiHttpError) {
        const details = (err.details || {}) as {
          cohort?: { name?: string; code?: string };
        };
        setRoomError({
          message: err.message,
          status: err.status,
          code: err.code,
          cohortName: details.cohort?.name,
          cohortCode: details.cohort?.code,
        });
      } else {
        setRoomError({
          message: err instanceof Error ? err.message : 'Không thể kết nối phòng học trực tuyến.',
        });
      }
    } finally {
      setRoomLoading(false);
    }
  }, [sessionId, isGuestEntry, joinedAsVerifiedGuest]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  // Attach local webcam stream to guest preview video element when in guest check screen
  useEffect(() => {
    if (webcamActive && localVideoStream && guestVideoRef.current) {
      guestVideoRef.current.srcObject = localVideoStream;
    }
  }, [webcamActive, localVideoStream, guestMode]);

  // Cleanup all streams & LiveKit room on unmount
  useEffect(() => {
    return () => {
      stopAllLocalMediaAndRoom();
    };
  }, [stopAllLocalMediaAndRoom]);

  // Extract primitive LiveKit token & server URL so SSE roomData updates never disconnect the WebRTC room!
  const activeLivekitToken = joinedAsVerifiedGuest
    ? guestMeta?.livekit?.token || ''
    : roomData?.livekit?.token || '';
  const activeLivekitServerUrl =
    (joinedAsVerifiedGuest
      ? guestMeta?.livekit?.serverUrl
      : roomData?.livekit?.serverUrl) ||
    'wss://project-3t-academy-live-3vunmpp5.livekit.cloud';

  // Connect to LiveKit SFU ONLY when session is actually LIVE (or when Instructor is inside the room)
  useEffect(() => {
    const canConnectWebRtc = isHost || joinedAsVerifiedGuest || sessionStatus === 'LIVE';
    if (!canConnectWebRtc || !activeLivekitToken || !activeLivekitServerUrl) {
      if (livekitRoomRef.current) {
        void livekitRoomRef.current.disconnect();
        livekitRoomRef.current = null;
      }
      setLivekitConnected(false);
      setLivekitConnecting(false);
      setRemoteVideoTracks([]);
      setLivekitRemoteParticipants([]);
      return;
    }

    let cancelled = false;
    setLivekitConnecting(true);
    const room = new Room({ adaptiveStream: true, dynacast: true });
    livekitRoomRef.current = room;

    const syncRemoteStateFromRoom = () => {
      if (cancelled) return;
      const nextVideoTracks: AttachedRemoteTrackItem[] = [];
      const nextParticipants: LiveParticipantItem[] = [];

      for (const participant of room.remoteParticipants.values()) {
        const cleanId = participant.identity.replace(/^acc-/, '');
        let isRemoteHost = false;
        let remoteRole = 'STUDENT';
        try {
          if (participant.metadata) {
            const parsed = JSON.parse(participant.metadata) as {
              isHost?: boolean;
              role?: string;
            };
            if (parsed.isHost || parsed.role === 'INSTRUCTOR' || parsed.role === 'ADMIN') {
              isRemoteHost = true;
              remoteRole = parsed.role || 'INSTRUCTOR';
            }
          }
        } catch {
          // Ignore metadata parse error
        }

        nextParticipants.push({
          accountId: cleanId,
          fullName: participant.name || participant.identity,
          role: remoteRole,
          roleLabel: isRemoteHost ? 'Giảng viên' : 'Học viên',
          isHost: isRemoteHost,
        });

        for (const pub of participant.trackPublications.values()) {
          if (!pub.isSubscribed) {
            try {
              pub.setSubscribed(true);
            } catch {
              // Ignore subscription call error
            }
          }
          const track = pub.track as RemoteTrack | undefined;
          if (!track) continue;

          if (track.kind === Track.Kind.Video) {
            const sid = pub.trackSid || `${participant.identity}-${pub.source}`;
            const isScreen =
              pub.source === Track.Source.ScreenShare ||
              pub.trackName?.toLowerCase().includes('screen');
            nextVideoTracks.push({
              sid,
              participantIdentity: participant.identity,
              participantName: participant.name || participant.identity,
              source: isScreen ? 'screen_share' : 'camera',
              track,
            });
          } else if (track.kind === Track.Kind.Audio && remoteAudioContainerRef.current) {
            const sid = pub.trackSid || `${participant.identity}-audio`;
            const existingAudio = remoteAudioContainerRef.current.querySelector(
              `audio[data-track-sid="${sid}"]`
            );
            if (!existingAudio) {
              const audioEl = track.attach();
              audioEl.setAttribute('data-track-sid', sid);
              remoteAudioContainerRef.current.appendChild(audioEl);
              void audioEl.play().catch(() => {});
            }
          }
        }
      }

      setRemoteVideoTracks(nextVideoTracks);
      setLivekitRemoteParticipants(nextParticipants);
    };

    const handleTrackUnsubscribed = (
      track: RemoteTrack,
      publication: RemoteTrackPublication
    ) => {
      track.detach();
      if (track.kind === Track.Kind.Audio && remoteAudioContainerRef.current) {
        const sid = publication.trackSid;
        const existingAudio = remoteAudioContainerRef.current.querySelector(
          `audio[data-track-sid="${sid}"]`
        );
        existingAudio?.remove();
      }
      syncRemoteStateFromRoom();
    };

    room.on(RoomEvent.TrackSubscribed, () => syncRemoteStateFromRoom());
    room.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    room.on(RoomEvent.TrackPublished, () => syncRemoteStateFromRoom());
    room.on(RoomEvent.TrackUnpublished, () => syncRemoteStateFromRoom());
    room.on(RoomEvent.ParticipantConnected, () => syncRemoteStateFromRoom());
    room.on(RoomEvent.ParticipantDisconnected, () => syncRemoteStateFromRoom());
    room.on(RoomEvent.Reconnected, () => syncRemoteStateFromRoom());

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      if (!cancelled) {
        setActiveSpeakerIdentities(speakers.map((s) => s.identity));
      }
    });
    room.on(RoomEvent.TrackMuted, (pub, participant) => {
      if (
        participant.identity === room.localParticipant.identity &&
        pub.kind === Track.Kind.Audio
      ) {
        setMicOn(false);
        setMediaNotice('Micro của bạn đã được tắt.');
      }
    });
    room.on(RoomEvent.Disconnected, () => {
      if (!cancelled) {
        setLivekitConnected(false);
        setLivekitConnecting(false);
        setRemoteVideoTracks([]);
        setLivekitRemoteParticipants([]);
        setActiveSpeakerIdentities([]);
      }
    });

    room
      .connect(activeLivekitServerUrl, activeLivekitToken)
      .then(async () => {
        if (cancelled) return;
        setLivekitConnected(true);
        setLivekitConnecting(false);

        // Immediately sync any remote tracks/participants already in the room!
        syncRemoteStateFromRoom();

        const camTrack = localMediaStreamRef.current?.getVideoTracks()?.[0];
        if (camTrack && camTrack.readyState === 'live' && camTrack.enabled) {
          await room.localParticipant
            .publishTrack(camTrack, { source: Track.Source.Camera })
            .catch(() => {});
        }
        const micTrack = localAudioStreamRef.current?.getAudioTracks()?.[0];
        if (micTrack && micTrack.readyState === 'live' && micTrack.enabled) {
          await room.localParticipant
            .publishTrack(micTrack, { source: Track.Source.Microphone })
            .catch(() => {});
        }
        const screenTrack = screenShareStreamRef.current?.getVideoTracks()?.[0];
        if (screenTrack && screenTrack.readyState === 'live') {
          await room.localParticipant
            .publishTrack(screenTrack, {
              source: Track.Source.ScreenShare,
              simulcast: false,
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLivekitConnected(false);
          setLivekitConnecting(false);
        }
      });

    return () => {
      cancelled = true;
      void room.disconnect();
      livekitRoomRef.current = null;
    };
  }, [activeLivekitToken, activeLivekitServerUrl, joinedAsVerifiedGuest, isHost, sessionStatus]);

  // Recording elapsed clock ticker
  useEffect(() => {
    if (!runtimeState.recording?.isRecording) {
      setRecordingElapsedSec(0);
      return;
    }
    const startMs = runtimeState.recording.startedAt
      ? Date.parse(runtimeState.recording.startedAt)
      : Date.now();
    const updateClock = () => {
      const diff = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
      setRecordingElapsedSec(diff);
    };
    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, [runtimeState.recording?.isRecording, runtimeState.recording?.startedAt]);

  // Connect to Backend SSE stream for real-time Chat, Q&A, Hand Raise, Reactions, Status, Mute, Kick & Online Presence
  useEffect(() => {
    const sseSessionId = roomData?.session?.id;
    if (!sseSessionId || typeof EventSource === 'undefined') return;
    const eventsUrl = learningApi.getLiveEventsUrl(sseSessionId);
    const source = new EventSource(eventsUrl);

    source.onopen = () => setSseConnected(true);
    source.onerror = () => setSseConnected(false);

    source.addEventListener('room_state', (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as LiveRoomRuntimeState;
        setRuntimeState(parsed);
        if (Array.isArray(parsed.activeParticipants)) {
          setRoomData((prev) =>
            prev
              ? {
                  ...prev,
                  participants: parsed.activeParticipants!,
                  participantCount: parsed.activeParticipants!.length,
                }
              : prev
          );
        }
      } catch {
        // Ignore malformed event
      }
    });

    source.addEventListener('participants_updated', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          participants: LiveParticipantItem[];
          participantCount: number;
        };
        if (Array.isArray(payload.participants)) {
          setRuntimeState((prev) => ({
            ...prev,
            activeParticipants: payload.participants,
          }));
          setRoomData((prev) =>
            prev
              ? {
                  ...prev,
                  participants: payload.participants,
                  participantCount: payload.participantCount ?? payload.participants.length,
                }
              : prev
          );
        }
      } catch {
        // Ignore
      }
    });

    source.addEventListener('chat_message', (evt) => {
      try {
        const msg = JSON.parse((evt as MessageEvent).data) as LiveSessionChatMessage;
        setChatMessages((prev) =>
          prev.some((existing) => existing.id === msg.id) ? prev : [...prev, msg]
        );
      } catch {
        // Ignore
      }
    });

    source.addEventListener('qa_created', (evt) => {
      try {
        const d = JSON.parse((evt as MessageEvent).data) as {
          id: string;
          authorName?: string;
          timestampLabel?: string;
          createdAt?: string;
          questionTitle?: string;
          questionBody?: string;
          votes?: number;
          verifiedByStaff?: boolean;
          isResolved?: boolean;
        };
        setQaList((prev) =>
          prev.some((q) => q.id === d.id)
            ? prev
            : [
                {
                  id: d.id,
                  author: d.authorName || 'Học viên',
                  time: d.timestampLabel || d.createdAt || 'Vừa xong',
                  question: d.questionTitle || d.questionBody || '',
                  votes: d.votes ?? 1,
                  answeredByInstructor: Boolean(d.verifiedByStaff || d.isResolved),
                },
                ...prev,
              ]
        );
      } catch {
        // Ignore
      }
    });

    source.addEventListener('qa_upvoted', (evt) => {
      try {
        const { threadId, votes } = JSON.parse((evt as MessageEvent).data) as {
          threadId: string;
          votes: number;
        };
        setQaList((prev) =>
          prev
            .map((q) => (q.id === String(threadId) ? { ...q, votes } : q))
            .sort((a, b) => b.votes - a.votes)
        );
      } catch {
        // Ignore
      }
    });

    source.addEventListener('qa_verified', (evt) => {
      try {
        const updated = JSON.parse((evt as MessageEvent).data) as { id: string };
        setQaList((prev) =>
          prev.map((q) =>
            q.id === String(updated.id) ? { ...q, answeredByInstructor: true } : q
          )
        );
      } catch {
        // Ignore
      }
    });

    source.addEventListener('hand_raise', (evt) => {
      try {
        const { raisedHands } = JSON.parse((evt as MessageEvent).data) as {
          raisedHands: LiveHandRaiseItem[];
        };
        setRuntimeState((prev) => ({ ...prev, raisedHands }));
      } catch {
        // Ignore
      }
    });

    source.addEventListener('reaction', (evt) => {
      try {
        const r = JSON.parse((evt as MessageEvent).data) as LiveReactionPayload;
        spawnFloatingReaction(r.label, r.senderName, r.id);
      } catch {
        // Ignore
      }
    });

    source.addEventListener('session_status', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          status: 'LIVE' | 'SCHEDULED' | 'REPLAY_READY';
          videoUrl: string;
          playbackType: 'MP4' | 'HLS' | 'NONE';
          hostBroadcast: LiveRoomRuntimeState['hostBroadcast'];
        };
        setRuntimeState((prev) => ({
          ...prev,
          hostBroadcast: payload.hostBroadcast || prev.hostBroadcast,
        }));
        updateSessionDetails(String(roomData.session.id), {
          status: payload.status,
          ...(payload.videoUrl ? { videoR2Key: payload.videoUrl } : {}),
        });
        setRoomData((prev) =>
          prev
            ? {
                ...prev,
                session: {
                  ...prev.session,
                  status: payload.status,
                },
                video: {
                  ...prev.video,
                  videoUrl: payload.videoUrl || prev.video.videoUrl,
                  playbackType: payload.playbackType || prev.video.playbackType,
                },
              }
            : prev
        );
        if (!isHost && payload.status !== 'LIVE') {
          stopAllLocalMediaAndRoom();
        }
      } catch {
        // Ignore
      }
    });

    source.addEventListener('participant_muted', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          mutedIdentities: string[];
          targetIdentities: string[];
          muteAllStudents: boolean;
          muted: boolean;
        };
        setRuntimeState((prev) => ({
          ...prev,
          mutedIdentities: payload.mutedIdentities || [],
        }));

        const myId = currentUser?.id ? String(currentUser.id) : '';
        const shouldMuteMe =
          !isHost &&
          payload.muted &&
          (payload.muteAllStudents ||
            payload.targetIdentities.includes(myId) ||
            payload.targetIdentities.includes(`acc-${myId}`));

        if (shouldMuteMe) {
          if (localAudioStreamRef.current) {
            localAudioStreamRef.current.getAudioTracks().forEach((t) => {
              t.enabled = false;
              t.stop();
            });
            localAudioStreamRef.current = null;
          }
          if (livekitRoomRef.current) {
            const micPub = livekitRoomRef.current.localParticipant.getTrackPublication(
              Track.Source.Microphone
            );
            if (micPub?.track) {
              void livekitRoomRef.current.localParticipant
                .unpublishTrack(micPub.track, false)
                .catch(() => {});
            }
          }
          setMicOn(false);
          setMediaNotice('Giảng viên đã tắt micro của bạn để giữ trật tự lớp học.');
        }
      } catch {
        // Ignore
      }
    });

    source.addEventListener('participant_kicked', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          kickedIdentities: string[];
          targetIdentities: string[];
          kicked: boolean;
        };
        setRuntimeState((prev) => ({
          ...prev,
          kickedIdentities: payload.kickedIdentities || [],
        }));

        const kickedSet = new Set(payload.kickedIdentities || []);
        setRoomData((prev) =>
          prev
            ? {
                ...prev,
                participants: prev.participants.filter(
                  (p) =>
                    p.isHost ||
                    (!kickedSet.has(p.accountId) && !kickedSet.has(`acc-${p.accountId}`))
                ),
              }
            : prev
        );

        const myId = currentUser?.id ? String(currentUser.id) : '';
        const shouldKickMe =
          !isHost &&
          payload.kicked &&
          (payload.targetIdentities.includes(myId) ||
            payload.targetIdentities.includes(`acc-${myId}`));

        if (shouldKickMe) {
          stopAllLocalMediaAndRoom();
          setRoomError({
            status: 403,
            code: 'KICKED_FROM_SESSION',
            message: 'Giảng viên đã mời bạn rời khỏi phòng học trực tuyến của buổi học này.',
          });
        }
      } catch {
        // Ignore
      }
    });

    source.addEventListener('recording_status', (evt) => {
      try {
        const recording = JSON.parse((evt as MessageEvent).data) as LiveRecordingState;
        setRuntimeState((prev) => ({
          ...prev,
          recording,
        }));
      } catch {
        // Ignore
      }
    });

    source.addEventListener('host_media_sync', (evt) => {
      try {
        const hostMedia = JSON.parse((evt as MessageEvent).data) as NonNullable<
          LiveRoomRuntimeState['hostMedia']
        >;
        setRuntimeState((prev) => ({
          ...prev,
          hostMedia,
        }));
        if (!hostMedia.camOn) {
          setHostWebRtcCameraStream(null);
        }
        if (!hostMedia.screenSharing) {
          setHostWebRtcScreenStream(null);
        }
      } catch {
        // Ignore
      }
    });

    source.addEventListener('live_audio_chunk', (evt) => {
      try {
        if (isHost || webRtcAudioConnectedRef.current) return;
        const payload = JSON.parse((evt as MessageEvent).data) as {
          fromAccountId: string;
          isHost: boolean;
          audioBase64: string;
        };
        if (!payload.isHost || !payload.audioBase64) return;
        const audio = new Audio(payload.audioBase64);
        audio.volume = 1.0;
        void audio.play().catch(() => {});
      } catch {
        // Ignore audio playback errors
      }
    });

    source.addEventListener('webrtc_signal', (evt) => {
      void (async () => {
        try {
          if (typeof RTCPeerConnection === 'undefined') return;
          const sig = JSON.parse((evt as MessageEvent).data) as {
            fromAccountId: string;
            fromName: string;
            isHost: boolean;
            targetAccountId?: string;
            signalType: 'offer' | 'answer' | 'ice-candidate' | 'request-offer' | 'media-stopped';
            sdp?: RTCSessionDescriptionInit;
            candidate?: RTCIceCandidateInit;
          };

          const myId = currentUser?.id ? String(currentUser.id) : '';
          if (sig.fromAccountId === myId) return;
          if (sig.targetAccountId && sig.targetAccountId !== myId) return;

          const sessIdStr = String(roomData.session.id);

          // 1. Instructor receives 'request-offer' from a Student -> create RTCPeerConnection and send offer
          if (isHost && sig.signalType === 'request-offer') {
            const hasAnyLocalMedia =
              Boolean(localMediaStreamRef.current?.getTracks().length) ||
              Boolean(screenShareStreamRef.current?.getTracks().length) ||
              Boolean(localAudioStreamRef.current?.getTracks().length);
            if (!hasAnyLocalMedia) return;

            const existingPc = peerConnectionsRef.current.get(sig.fromAccountId);
            if (existingPc) {
              try {
                existingPc.close();
              } catch {
                // Ignore
              }
            }

            const pc = new RTCPeerConnection({
              iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
            });
            peerConnectionsRef.current.set(sig.fromAccountId, pc);

            pc.onicecandidate = (iceEv) => {
              if (iceEv.candidate) {
                void learningApi
                  .sendLiveRtcSignal(sessIdStr, {
                    targetAccountId: sig.fromAccountId,
                    signalType: 'ice-candidate',
                    candidate: iceEv.candidate.toJSON(),
                  })
                  .catch(() => {});
              }
            };

            if (localAudioStreamRef.current) {
              for (const track of localAudioStreamRef.current.getAudioTracks()) {
                pc.addTrack(track, localAudioStreamRef.current);
              }
            }
            if (localMediaStreamRef.current) {
              for (const track of localMediaStreamRef.current.getVideoTracks()) {
                pc.addTrack(track, localMediaStreamRef.current);
              }
            }
            if (screenShareStreamRef.current) {
              for (const track of screenShareStreamRef.current.getTracks()) {
                pc.addTrack(track, screenShareStreamRef.current);
              }
            }

            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            await learningApi.sendLiveRtcSignal(sessIdStr, {
              targetAccountId: sig.fromAccountId,
              signalType: 'offer',
              sdp: pc.localDescription,
            });
            return;
          }

          // 2. Instructor receives 'answer' from Student
          if (isHost && sig.signalType === 'answer' && sig.sdp) {
            const pc = peerConnectionsRef.current.get(sig.fromAccountId);
            if (pc && pc.signalingState !== 'stable') {
              await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
            }
            return;
          }

          // 3. Student receives 'offer' from Instructor
          if (!isHost && sig.isHost && sig.signalType === 'offer' && sig.sdp) {
            const existingPc = peerConnectionsRef.current.get('host');
            if (existingPc) {
              try {
                existingPc.close();
              } catch {
                // Ignore
              }
            }

            const pc = new RTCPeerConnection({
              iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
            });
            peerConnectionsRef.current.set('host', pc);
            let receivedVideoCount = 0;

            pc.onicecandidate = (iceEv) => {
              if (iceEv.candidate) {
                void learningApi
                  .sendLiveRtcSignal(sessIdStr, {
                    targetAccountId: sig.fromAccountId,
                    signalType: 'ice-candidate',
                    candidate: iceEv.candidate.toJSON(),
                  })
                  .catch(() => {});
              }
            };

            pc.ontrack = (trackEv) => {
              const stream = trackEv.streams[0] || new MediaStream([trackEv.track]);
              if (trackEv.track.kind === 'audio') {
                webRtcAudioConnectedRef.current = true;
                if (remoteAudioContainerRef.current) {
                  const sid = `webrtc-audio-${trackEv.track.id}`;
                  let audioEl = remoteAudioContainerRef.current.querySelector(
                    `audio[data-track-sid="${sid}"]`
                  ) as HTMLAudioElement | null;
                  if (!audioEl) {
                    audioEl = document.createElement('audio');
                    audioEl.autoplay = true;
                    audioEl.setAttribute('playsinline', 'true');
                    audioEl.setAttribute('data-track-sid', sid);
                    remoteAudioContainerRef.current.appendChild(audioEl);
                  }
                  audioEl.srcObject = stream;
                  void audioEl.play().catch(() => {});
                }
                trackEv.track.onended = () => {
                  webRtcAudioConnectedRef.current = false;
                };
              } else if (trackEv.track.kind === 'video') {
                receivedVideoCount += 1;
                const label = (trackEv.track.label || '').toLowerCase();
                const settings =
                  typeof trackEv.track.getSettings === 'function'
                    ? (trackEv.track.getSettings() as MediaTrackSettings & { displaySurface?: string })
                    : undefined;
                const currentHostMedia = hostMediaRef.current;
                const onlyScreenActiveOnHost =
                  Boolean(currentHostMedia?.screenSharing) && !currentHostMedia?.camOn;
                const isScreen =
                  onlyScreenActiveOnHost ||
                  Boolean(settings?.displaySurface) ||
                  label.includes('screen') ||
                  label.includes('window') ||
                  label.includes('display') ||
                  label.includes('monitor') ||
                  label.includes('web-contents') ||
                  label.includes('màn hình') ||
                  label.includes('cửa sổ') ||
                  receivedVideoCount > 1;
                if (isScreen) {
                  setHostWebRtcScreenStream(stream);
                  trackEv.track.onended = () => setHostWebRtcScreenStream(null);
                } else {
                  setHostWebRtcCameraStream(stream);
                  trackEv.track.onended = () => setHostWebRtcCameraStream(null);
                }
              }
            };

            await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await learningApi.sendLiveRtcSignal(sessIdStr, {
              targetAccountId: sig.fromAccountId,
              signalType: 'answer',
              sdp: pc.localDescription,
            });
            return;
          }

          // 4. Both sides handle 'ice-candidate'
          if (sig.signalType === 'ice-candidate' && sig.candidate) {
            const key = isHost ? sig.fromAccountId : 'host';
            const pc = peerConnectionsRef.current.get(key);
            if (pc) {
              await pc.addIceCandidate(new RTCIceCandidate(sig.candidate)).catch(() => {});
            }
          }
        } catch {
          // Ignore WebRTC signaling errors; SSE frame/audio sync continues seamlessly
        }
      })();
    });

    // When Student connects to SSE, request WebRTC offer from Instructor
    if (!isHost) {
      window.setTimeout(() => {
        void learningApi
          .sendLiveRtcSignal(String(roomData.session.id), {
            signalType: 'request-offer',
          })
          .catch(() => {});
      }, 400);
    }

    return () => {
      source.close();
      setSseConnected(false);
    };
  }, [
    roomData?.session?.id,
    spawnFloatingReaction,
    currentUser?.id,
    isHost,
    stopAllLocalMediaAndRoom,
    updateSessionDetails,
  ]);

  // Helper for Instructor to push WebRTC offer to all active students in the room
  const broadcastInstructorWebRtcOffer = useCallback(async () => {
    if (!isHost || !activeSessionId || typeof RTCPeerConnection === 'undefined') return;
    const students = (runtimeState.activeParticipants || roomData?.participants || []).filter(
      (p) => !p.isHost && p.accountId && p.accountId !== currentAccountId
    );
    for (const stu of students) {
      try {
        const existing = peerConnectionsRef.current.get(stu.accountId);
        if (existing) {
          try {
            existing.close();
          } catch {
            // Ignore
          }
        }
        const pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        peerConnectionsRef.current.set(stu.accountId, pc);

        pc.onicecandidate = (iceEv) => {
          if (iceEv.candidate) {
            void learningApi
              .sendLiveRtcSignal(String(activeSessionId), {
                targetAccountId: stu.accountId,
                signalType: 'ice-candidate',
                candidate: iceEv.candidate.toJSON(),
              })
              .catch(() => {});
          }
        };

        if (localAudioStreamRef.current) {
          for (const track of localAudioStreamRef.current.getAudioTracks()) {
            pc.addTrack(track, localAudioStreamRef.current);
          }
        }
        if (localMediaStreamRef.current) {
          for (const track of localMediaStreamRef.current.getVideoTracks()) {
            pc.addTrack(track, localMediaStreamRef.current);
          }
        }
        if (screenShareStreamRef.current) {
          for (const track of screenShareStreamRef.current.getTracks()) {
            pc.addTrack(track, screenShareStreamRef.current);
          }
        }

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await learningApi.sendLiveRtcSignal(String(activeSessionId), {
          targetAccountId: stu.accountId,
          signalType: 'offer',
          sdp: pc.localDescription,
        });
      } catch {
        // Ignore individual peer error
      }
    }
  }, [
    isHost,
    activeSessionId,
    runtimeState.activeParticipants,
    roomData?.participants,
    currentAccountId,
  ]);

    // Auto-open room to LIVE when Instructor starts Camera, Mic, or Screen Share while session is SCHEDULED
  useEffect(() => {
    if (!isHost || !activeSessionId) return;
    if ((camOn || micOn || screenSharing) && sessionStatus === 'SCHEDULED') {
      void teachApi
        .updateSessionLiveStatus(String(activeSessionId), { status: 'LIVE' })
        .then((res) => {
          updateSessionDetails(String(activeSessionId), { status: res.status });
          setRoomData((prev) =>
            prev
              ? {
                  ...prev,
                  session: { ...prev.session, status: res.status },
                }
              : prev
          );
        })
        .catch(() => {});
    }
  }, [isHost, activeSessionId, camOn, micOn, screenSharing, sessionStatus, updateSessionDetails]);

  // Gentle backup poll when Student is waiting for Instructor to start LIVE
  useEffect(() => {
    if (isHost || joinedAsVerifiedGuest || sessionStatus === 'LIVE' || !sessionId) return;
    const poll = window.setInterval(() => {
      void learningApi
        .getLiveSessionRoom(sessionId)
        .then((data) => {
          if (data.session.status === 'LIVE') {
            setRoomData(data);
            setRuntimeState(data.roomState ?? DEFAULT_ROOM_STATE);
          }
        })
        .catch(() => {});
    }, 5000);
    return () => window.clearInterval(poll);
  }, [isHost, joinedAsVerifiedGuest, sessionStatus, sessionId]);

  // Zero-config Real-time Instructor Camera + Screen Share Frame & Audio Sync over SSE
  useEffect(() => {
    if (!isHost || !activeSessionId) return;

    // Immediately notify students of current camOn / micOn / screenSharing flags
    void learningApi
      .syncLiveHostMedia(String(activeSessionId), {
        camOn,
        micOn,
        screenSharing,
      })
      .catch(() => {});

    if (camOn || micOn || screenSharing) {
      void broadcastInstructorWebRtcOffer();
    }

    if (!camOn && !screenSharing) return;

    const camVideo = document.createElement('video');
    camVideo.muted = true;
    camVideo.playsInline = true;
    if (localVideoStream) {
      camVideo.srcObject = localVideoStream;
      void camVideo.play().catch(() => {});
    }

    const screenVideo = document.createElement('video');
    screenVideo.muted = true;
    screenVideo.playsInline = true;
    if (screenShareStream) {
      screenVideo.srcObject = screenShareStream;
      void screenVideo.play().catch(() => {});
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    let busy = false;

    const captureAndSync = async () => {
      if (busy || !ctx) return;
      busy = true;
      try {
        let cameraFrameDataUrl: string | undefined;
        let screenFrameDataUrl: string | undefined;

        if (camOn && localVideoStream && camVideo.readyState >= 2) {
          canvas.width = 480;
          canvas.height = 270;
          ctx.drawImage(camVideo, 0, 0, canvas.width, canvas.height);
          cameraFrameDataUrl = canvas.toDataURL('image/jpeg', 0.55);
        }

        if (screenSharing && screenShareStream && screenVideo.readyState >= 2) {
          canvas.width = 854;
          canvas.height = 480;
          ctx.drawImage(screenVideo, 0, 0, canvas.width, canvas.height);
          screenFrameDataUrl = canvas.toDataURL('image/jpeg', 0.58);
        }

        if (cameraFrameDataUrl || screenFrameDataUrl) {
          await learningApi.syncLiveHostMedia(String(activeSessionId), {
            camOn,
            micOn,
            screenSharing,
            cameraFrameDataUrl,
            screenFrameDataUrl,
          });
        }
      } catch {
        // Ignore frame sync error
      } finally {
        busy = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void captureAndSync();
    }, 450);

    return () => {
      window.clearInterval(intervalId);
      camVideo.srcObject = null;
      screenVideo.srcObject = null;
    };
  }, [
    isHost,
    activeSessionId,
    camOn,
    micOn,
    screenSharing,
    localVideoStream,
    screenShareStream,
    broadcastInstructorWebRtcOffer,
  ]);

  // Real-time Instructor Microphone Audio Chunk Relay over SSE (so students hear Instructor even if UDP WebRTC is blocked)
  useEffect(() => {
    if (!isHost || !activeSessionId || !micOn || !localAudioStreamRef.current) return;
    if (typeof MediaRecorder === 'undefined') return;

    let cancelled = false;
    let seq = 0;
    const stream = localAudioStreamRef.current;
    const mimeType =
      typeof MediaRecorder.isTypeSupported === 'function' &&
      MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

    const recordSlice = () => {
      if (cancelled || !localAudioStreamRef.current) return;
      try {
        const rec = new MediaRecorder(stream, { mimeType });
        const chunks: BlobPart[] = [];
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };
        rec.onstop = () => {
          if (cancelled || chunks.length === 0) return;
          const blob = new Blob(chunks, { type: mimeType });
          const reader = new FileReader();
          reader.onloadend = () => {
            if (typeof reader.result === 'string' && !cancelled) {
              seq += 1;
              void learningApi
                .syncLiveHostMedia(String(activeSessionId), {
                  micOn: true,
                  audioChunkBase64: reader.result,
                  audioMimeType: mimeType,
                  audioSeq: seq,
                })
                .catch(() => {});
            }
          };
          reader.readAsDataURL(blob);
          if (!cancelled) {
            recordSlice();
          }
        };
        rec.start();
        window.setTimeout(() => {
          if (rec.state === 'recording') {
            try {
              rec.stop();
            } catch {
              // Ignore
            }
          }
        }, 950);
      } catch {
        // Ignore recorder error
      }
    };

    recordSlice();

    return () => {
      cancelled = true;
    };
  }, [isHost, activeSessionId, micOn]);

  // Real browser camera & microphone control
  const handleToggleCamera = async () => {
    if (camOn && localMediaStreamRef.current) {
      const videoTracks = localMediaStreamRef.current.getVideoTracks();
      videoTracks.forEach((t) => {
        t.enabled = false;
        t.stop();
      });
      localMediaStreamRef.current = null;
      setLocalVideoStream(null);
      setWebcamActive(false);
      setCamOn(false);
      setMediaNotice('Đã tắt Camera.');

      if (livekitRoomRef.current) {
        const camPub = livekitRoomRef.current.localParticipant.getTrackPublication(
          Track.Source.Camera
        );
        if (camPub?.track) {
          await livekitRoomRef.current.localParticipant
            .unpublishTrack(camPub.track, false)
            .catch(() => {});
        }
      }
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMediaNotice('Trình duyệt hiện tại chưa hỗ trợ mở Camera.');
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: 'user',
          },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      localMediaStreamRef.current = stream;
      setLocalVideoStream(stream);
      setWebcamActive(true);
      setCamOn(true);
      setMediaNotice('Đã bật Camera.');

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          localMediaStreamRef.current = null;
          setLocalVideoStream(null);
          setWebcamActive(false);
          setCamOn(false);
        };
        if (livekitRoomRef.current && livekitRoomRef.current.state === 'connected') {
          const existingPub = livekitRoomRef.current.localParticipant.getTrackPublication(
            Track.Source.Camera
          );
          if (existingPub?.track) {
            await livekitRoomRef.current.localParticipant
              .unpublishTrack(existingPub.track, false)
              .catch(() => {});
          }
          await livekitRoomRef.current.localParticipant
            .publishTrack(videoTrack, { source: Track.Source.Camera })
            .catch(() => {});
        }
      }
    } catch {
      setMediaNotice(
        'Không thể mở Camera. Vui lòng cho phép quyền Camera trên trình duyệt hoặc kiểm tra thiết bị.'
      );
    }
  };

  const handleToggleMic = async () => {
    if (micOn && localAudioStreamRef.current) {
      localAudioStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = false;
        t.stop();
      });
      localAudioStreamRef.current = null;
      setMicOn(false);
      setMediaNotice('Đã tắt Micro.');

      if (livekitRoomRef.current) {
        const micPub = livekitRoomRef.current.localParticipant.getTrackPublication(
          Track.Source.Microphone
        );
        if (micPub?.track) {
          await livekitRoomRef.current.localParticipant
            .unpublishTrack(micPub.track, false)
            .catch(() => {});
        }
      }
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMediaNotice('Trình duyệt hiện tại không hỗ trợ Micro.');
      return;
    }
    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      localAudioStreamRef.current = audioStream;
      setMicOn(true);
      setMediaNotice('Đã bật Micro.');

      const audioTrack = audioStream.getAudioTracks()[0];
      if (audioTrack && livekitRoomRef.current && livekitRoomRef.current.state === 'connected') {
        const existingPub = livekitRoomRef.current.localParticipant.getTrackPublication(
          Track.Source.Microphone
        );
        if (existingPub?.track) {
          await livekitRoomRef.current.localParticipant
            .unpublishTrack(existingPub.track, false)
            .catch(() => {});
        }
        await livekitRoomRef.current.localParticipant
          .publishTrack(audioTrack, { source: Track.Source.Microphone })
          .catch(() => {});
      }
    } catch {
      setMediaNotice('Không tìm thấy Micro hoặc quyền truy cập bị từ chối.');
    }
  };

  const startScreenShareInternal = async (): Promise<MediaStream | null> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      setMediaNotice('Trình duyệt hiện tại không hỗ trợ chia sẻ màn hình.');
      return null;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
        audio: true,
      });
      screenShareStreamRef.current = displayStream;
      setScreenShareStream(displayStream);
      setScreenSharing(true);
      setStageViewMode('STAGE');
      setMediaNotice('Đang chia sẻ màn hình với cả lớp.');

      const videoTrack = displayStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (livekitRoomRef.current) {
            const screenPub = livekitRoomRef.current.localParticipant.getTrackPublication(
              Track.Source.ScreenShare
            );
            if (screenPub?.track) {
              void livekitRoomRef.current.localParticipant
                .unpublishTrack(screenPub.track, false)
                .catch(() => {});
            }
          }
          screenShareStreamRef.current = null;
          setScreenShareStream(null);
          setScreenSharing(false);
        };
        if (livekitRoomRef.current && livekitRoomRef.current.state === 'connected') {
          const existingScreenPub =
            livekitRoomRef.current.localParticipant.getTrackPublication(
              Track.Source.ScreenShare
            );
          if (existingScreenPub?.track) {
            await livekitRoomRef.current.localParticipant
              .unpublishTrack(existingScreenPub.track, false)
              .catch(() => {});
          }
          await livekitRoomRef.current.localParticipant
            .publishTrack(videoTrack, {
              source: Track.Source.ScreenShare,
              simulcast: false,
            })
            .catch(() => {});
        }
      }
      return displayStream;
    } catch {
      setMediaNotice('Bạn đã hủy chọn cửa sổ chia sẻ màn hình.');
      return null;
    }
  };

  const handleToggleScreenShare = async () => {
    if (screenSharing) {
      if (screenShareStreamRef.current) {
        screenShareStreamRef.current.getTracks().forEach((t) => t.stop());
        screenShareStreamRef.current = null;
      }
      setScreenShareStream(null);
      setScreenSharing(false);
      setMediaNotice('Đã dừng chia sẻ màn hình.');

      if (livekitRoomRef.current) {
        const screenPub = livekitRoomRef.current.localParticipant.getTrackPublication(
          Track.Source.ScreenShare
        );
        if (screenPub?.track) {
          await livekitRoomRef.current.localParticipant
            .unpublishTrack(screenPub.track, false)
            .catch(() => {});
        }
      }
      return;
    }

    await startScreenShareInternal();
  };

  const handleToggleHandRaise = async () => {
    const nextRaised = !handRaised;
    try {
      const res = await learningApi.setLiveHandRaise(activeSessionId, nextRaised);
      setRuntimeState((prev) => ({ ...prev, raisedHands: res.raisedHands }));
    } catch {
      setMediaNotice('Không thể cập nhật trạng thái giơ tay phát biểu.');
    }
  };

  const handleSendReaction = async (label: string) => {
    const senderName = currentUser?.fullName || guestDisplayName || 'Học viên';
    spawnFloatingReaction(label, senderName);
    try {
      await learningApi.sendLiveReaction(activeSessionId, label);
    } catch {
      // Visual reaction already displayed locally
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    const text = chatInput.trim();
    setChatInput('');
    try {
      const created = await learningApi.sendLiveSessionChat(activeSessionId, text);
      if (created?.id) {
        setChatMessages((prev) =>
          prev.some((existing) => existing.id === created.id) ? prev : [...prev, created]
        );
      }
    } catch {
      setMediaNotice('Không gửi được tin nhắn. Vui lòng thử lại.');
    }
  };

  const handleAskQa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newQaText.trim()) return;
    const questionText = newQaText.trim();
    setNewQaText('');
    try {
      const res = await learningApi.createSessionQuestion(
        activeSessionId,
        questionText,
        0,
        questionText
      );
      const createdThread = res.thread;
      if (createdThread) {
        setQaList((prev) =>
          prev.some((q) => q.id === createdThread.id)
            ? prev
            : [
                {
                  id: createdThread.id,
                  author: createdThread.authorName || currentUser?.fullName || 'Học viên',
                  time: createdThread.timestampLabel || 'Vừa xong',
                  question: createdThread.questionTitle || questionText,
                  votes: 1,
                  answeredByInstructor: Boolean(createdThread.verifiedByStaff),
                },
                ...prev,
              ]
        );
      }
    } catch {
      setMediaNotice('Không gửi được câu hỏi lên hệ thống.');
    }
  };

  const handleUpvoteQa = async (id: string) => {
    try {
      const res = await learningApi.upvoteLiveDiscussion(id);
      setQaList((prev) =>
        prev
          .map((q) => (q.id === id ? { ...q, votes: res.votes } : q))
          .sort((a, b) => b.votes - a.votes)
      );
    } catch {
      // Ignore upvote error
    }
  };

  const handleRequestLateJoinSummary = async () => {
    const hasSavedVideo = Boolean((activeSession?.videoR2Key || '').trim());
    const hasLiveActivity = chatMessages.length > 0 || qaList.length > 0;

    if (!hasSavedVideo && !hasLiveActivity) {
      setLateJoinAiSummaryText(
        'Buổi học trực tuyến vừa mới bắt đầu, hiện chưa có nội dung thảo luận, câu hỏi hay bản ghi bài giảng nào được ghi nhận trong phòng học. Khi Giảng viên giảng bài và lớp học có trao đổi tại mục Trò chuyện / Hỏi đáp, bạn có thể bấm lại nút này để tổng hợp nhanh diễn biến thực tế.'
      );
      return;
    }

    if (!hasSavedVideo && hasLiveActivity) {
      const recentChats = chatMessages
        .slice(-5)
        .map((m) => `• ${m.senderName || m.sender}: ${m.text}`)
        .join('\n');
      const recentQa = qaList
        .slice(0, 5)
        .map(
          (q) =>
            `• Câu hỏi từ ${q.author}: "${q.question}" (${
              q.answeredByInstructor ? 'Đã được Giảng viên giải đáp' : `${q.votes} lượt quan tâm`
            })`
        )
        .join('\n');

      const summaryParts: string[] = [
        `Tổng hợp diễn biến trực tiếp của Buổi ${activeSession?.sessionOrder || 1}: ${activeSession?.title || ''}`,
      ];
      if (recentQa) {
        summaryParts.push(`Các câu hỏi thảo luận trong phòng (${qaList.length}):\n${recentQa}`);
      }
      if (recentChats) {
        summaryParts.push(`Trao đổi gần nhất trong lớp (${chatMessages.length} tin nhắn):\n${recentChats}`);
      }
      setLateJoinAiSummaryText(summaryParts.join('\n\n'));
      return;
    }

    setIsGeneratingSummary(true);
    try {
      const res = await learningApi.askSessionAiTutor(
        activeSessionId,
        'Tóm tắt nội dung trọng tâm của buổi học này'
      );
      if (res?.answerMd) {
        setLateJoinAiSummaryText(res.answerMd);
      }
    } catch {
      setLateJoinAiSummaryText('Không thể kết nối Trợ giảng AI vào lúc này.');
    } finally {
      setIsGeneratingSummary(false);
    }
  };

  const handleUpdateHostBroadcast = async (
    overrides?: { status?: 'LIVE' | 'SCHEDULED' | 'REPLAY_READY'; videoR2Key?: string }
  ) => {
    setIsUpdatingHostState(true);
    try {
      const res = await teachApi.updateSessionLiveStatus(activeSessionId, {
        status: overrides?.status,
        videoR2Key: overrides?.videoR2Key,
      });
      setRuntimeState((prev) => ({ ...prev, hostBroadcast: res.hostBroadcast }));
      updateSessionDetails(String(activeSessionId), {
        status: res.status,
        ...(overrides?.videoR2Key ? { videoR2Key: overrides.videoR2Key } : {}),
      });
      setRoomData((prev) =>
        prev
          ? {
              ...prev,
              session: {
                ...prev.session,
                status: res.status,
                videoR2Key: overrides?.videoR2Key ?? prev.session.videoR2Key,
              },
              video: {
                ...prev.video,
                videoUrl: res.videoUrl,
                playbackType: res.playbackType,
              },
            }
          : prev
      );
      if (res.status !== 'LIVE') {
        stopAllLocalMediaAndRoom();
      }
      setMediaNotice(
        res.status === 'LIVE'
          ? 'Đã mở phòng học trực tuyến. Học viên trong lớp đã có thể vào học.'
          : res.status === 'REPLAY_READY'
            ? 'Đã kết thúc buổi học trực tuyến và lưu trạng thái hoàn thành có bản ghi.'
            : 'Đã đóng phòng học trực tuyến (chưa lưu bản ghi video nên buổi học giữ trạng thái chưa diễn ra).'
      );
    } catch {
      setMediaNotice('Không cập nhật được trạng thái buổi học.');
    } finally {
      setIsUpdatingHostState(false);
    }
  };

  // Host mutes a specific noisy student
  const handleMuteParticipant = async (targetIdentity: string, studentName?: string) => {
    try {
      const res = await teachApi.muteSessionParticipant(activeSessionId, {
        targetIdentity,
        muteAllStudents: false,
        muted: true,
      });
      setRuntimeState((prev) => ({
        ...prev,
        mutedIdentities: res.mutedIdentities,
      }));
      setMediaNotice(
        studentName
          ? `Đã tắt micro của học viên ${studentName}.`
          : 'Đã tắt micro của học viên.'
      );
    } catch {
      setMediaNotice('Không thể tắt micro của học viên này.');
    }
  };

  // Host kicks a disruptive student from the live room
  const handleKickParticipant = async (targetIdentity: string, studentName?: string) => {
    try {
      const res = await teachApi.kickSessionParticipant(activeSessionId, {
        targetIdentity,
        kicked: true,
      });
      setRuntimeState((prev) => ({
        ...prev,
        kickedIdentities: res.kickedIdentities,
      }));
      const kickedSet = new Set(res.kickedIdentities);
      setRoomData((prev) =>
        prev
          ? {
              ...prev,
              participants: prev.participants.filter(
                (p) =>
                  p.isHost ||
                  (!kickedSet.has(p.accountId) && !kickedSet.has(`acc-${p.accountId}`))
              ),
            }
          : prev
      );
      setMediaNotice(
        studentName
          ? `Đã mời ${studentName} ra khỏi phòng học.`
          : 'Đã mời học viên ra khỏi phòng học.'
      );
    } catch {
      setMediaNotice('Không thể mời học viên này ra khỏi phòng.');
    }
  };

  // ============================================================================
  // 2-STEP RECORDING FLOW:
  // Step 1: Start Recording -> Records Screen Share or Camera + Mic
  // Step 2: Stop Recording -> Stops recording WITHOUT ending Live, shows Preview + "Lưu bản ghi (MP4)" / "Không lưu (Hủy)"
  // ============================================================================
  const handleStartRecording = async () => {
    setIsRecordingBusy(true);
    try {
      let baseVideoStream =
        screenShareStreamRef.current || localMediaStreamRef.current;

      // If Instructor hasn't turned on Screen Share or Camera yet, prompt Screen Share so there is a real video stream to record
      if (!baseVideoStream || baseVideoStream.getVideoTracks().length === 0) {
        baseVideoStream = await startScreenShareInternal();
      }

      if (!baseVideoStream || baseVideoStream.getVideoTracks().length === 0) {
        setMediaNotice(
          'Vui lòng bật Chia sẻ màn hình hoặc Camera trước khi bấm Ghi hình để bản ghi có hình ảnh.'
        );
        return;
      }

      // Clear any previous unsaved draft
      if (pendingRecording?.previewUrl) {
        URL.revokeObjectURL(pendingRecording.previewUrl);
      }
      setPendingRecording(null);

      const res = await teachApi.startSessionRecording(activeSessionId);
      setRuntimeState((prev) => ({
        ...prev,
        recording: res.recording,
      }));
      recordingStartMsRef.current = Date.now();

      if (typeof MediaRecorder !== 'undefined') {
        const combinedTracks: MediaStreamTrack[] = [
          ...baseVideoStream.getVideoTracks(),
          ...baseVideoStream.getAudioTracks(),
        ];
        if (localAudioStreamRef.current) {
          combinedTracks.push(...localAudioStreamRef.current.getAudioTracks());
        }
        const combinedStream = new MediaStream(combinedTracks);

        const preferredMime =
          typeof MediaRecorder.isTypeSupported === 'function' &&
          MediaRecorder.isTypeSupported('video/mp4')
            ? 'video/mp4'
            : typeof MediaRecorder.isTypeSupported === 'function' &&
                MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
              ? 'video/webm;codecs=vp8,opus'
              : 'video/webm';

        recordedChunksRef.current = [];
        const recorder = new MediaRecorder(combinedStream, {
          mimeType: preferredMime,
        });
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            recordedChunksRef.current.push(ev.data);
          }
        };
        recorder.start(1000);
        mediaRecorderRef.current = recorder;
      }

      setMediaNotice('Đã bắt đầu ghi hình buổi học.');
    } catch {
      setMediaNotice('Không thể bắt đầu ghi hình buổi học.');
    } finally {
      setIsRecordingBusy(false);
    }
  };

  const blobToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('Failed to read blob'));
        }
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

  // Step 2: Stop recording WITHOUT ending Live, and let Instructor preview & choose Save or Discard!
  const handleStopRecording = async () => {
    setIsRecordingBusy(true);
    try {
      let mimeType = 'video/mp4';
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== 'inactive'
      ) {
        mimeType = mediaRecorderRef.current.mimeType || 'video/mp4';
        await new Promise<void>((resolve) => {
          const rec = mediaRecorderRef.current!;
          rec.onstop = () => resolve();
          rec.stop();
        });
      }
      mediaRecorderRef.current = null;

      const elapsed =
        recordingElapsedSec > 0
          ? recordingElapsedSec
          : recordingStartMsRef.current > 0
            ? Math.max(1, Math.floor((Date.now() - recordingStartMsRef.current) / 1000))
            : 1;

      // Notify backend that recording stopped while keeping session LIVE (markReplayReady: false)
      const stopped = await teachApi.stopSessionRecording(activeSessionId, {
        markReplayReady: false,
      });
      setRuntimeState((prev) => ({
        ...prev,
        recording: stopped.recording,
      }));

      if (recordedChunksRef.current.length > 0) {
        const blob = new Blob(recordedChunksRef.current, { type: mimeType });
        recordedChunksRef.current = [];
        const previewUrl = URL.createObjectURL(blob);
        setPendingRecording({
          blob,
          previewUrl,
          durationSec: elapsed,
          sizeBytes: blob.size,
          mimeType,
        });
        setMediaNotice(
          'Đã dừng ghi hình (Phòng Live vẫn đang hoạt động). Hãy kiểm tra bản ghi bên dưới và bấm "Lưu bản ghi" hoặc "Hủy bỏ".'
        );
      } else {
        setMediaNotice(
          'Đã dừng ghi hình (Phòng Live vẫn đang hoạt động bình thường).'
        );
      }
    } catch {
      setMediaNotice('Đã dừng ghi hình.');
    } finally {
      setIsRecordingBusy(false);
    }
  };

  // Explicit Save Recording to Cloudflare R2 (Direct Presigned PUT first, Base64 fallback for small files)
  const handleSavePendingRecording = async () => {
    if (!pendingRecording) return;
    setIsUploadingRecording(true);
    try {
      let finalStatus: 'LIVE' | 'SCHEDULED' | 'REPLAY_READY' = sessionStatus;
      let finalVideoUrl = '';
      let finalRecording = runtimeState.recording;

      let uploadedViaPresigned = false;
      try {
        const presigned = await learningApi.presignLiveRecordingUpload(
          String(activeSessionId),
          'video/mp4'
        );
        const targetPutUrl = presigned.presignedUploadUrl || presigned.uploadUrl;
        if (targetPutUrl) {
          const putRes = await fetch(targetPutUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'video/mp4' },
            body: pendingRecording.blob,
          });
          if (putRes.ok) {
            const stopped = await teachApi.stopSessionRecording(activeSessionId, {
              objectKey: presigned.objectKey,
              markReplayReady: false,
            });
            finalStatus = stopped.status;
            finalVideoUrl = stopped.videoUrl || presigned.publicUrl;
            finalRecording = stopped.recording;
            uploadedViaPresigned = true;
          }
        }
      } catch {
        // Fallback to API Base64 upload below
      }

      if (!uploadedViaPresigned) {
        const base64Data = await blobToBase64(pendingRecording.blob);
        const uploaded = await teachApi.uploadSessionRecordingToR2(
          activeSessionId,
          {
            fileName: `buoi-${sessionOrder}-session-${activeSessionId}-${Date.now()}.mp4`,
            contentType: 'video/mp4',
            base64Data,
            markReplayReady: false,
          }
        );
        finalStatus = uploaded.status;
        finalVideoUrl = uploaded.videoUrl;
        finalRecording = uploaded.recording;
      }

      if (finalRecording) {
        setRuntimeState((prev) => ({
          ...prev,
          recording: finalRecording,
        }));
      }
      updateSessionDetails(String(activeSessionId), {
        status: finalStatus,
        videoR2Key: finalVideoUrl,
      });
      setRoomData((prev) =>
        prev
          ? {
              ...prev,
              session: {
                ...prev.session,
                status: finalStatus,
                videoR2Key: finalVideoUrl,
              },
              video: {
                ...prev.video,
                videoUrl: finalVideoUrl,
                playbackType: 'MP4',
              },
            }
          : prev
      );

      URL.revokeObjectURL(pendingRecording.previewUrl);
      setPendingRecording(null);
      setMediaNotice(
        'Đã lưu bản ghi MP4 lên hệ thống thành công! Học viên có thể xem lại trong mục Video bài giảng.'
      );
    } catch {
      setMediaNotice('Không thể tải bản ghi lên hệ thống. Vui lòng thử bấm Lưu lại.');
    } finally {
      setIsUploadingRecording(false);
    }
  };

  // Explicit Discard Recording without saving/uploading
  const handleDiscardPendingRecording = () => {
    if (pendingRecording?.previewUrl) {
      URL.revokeObjectURL(pendingRecording.previewUrl);
    }
    setPendingRecording(null);
    recordedChunksRef.current = [];
    setMediaNotice('Đã hủy bỏ bản ghi nháp (không lưu lên hệ thống).');
  };

  const handleVerifyAndJoinGuestStage = async () => {
    setIsVerifyingGuest(true);
    setGuestVerifyError(null);
    try {
      const verified = await learningApi.verifyGuestSpeakerToken(
        guestInviteToken,
        sessionId === 'guest' ? undefined : sessionId,
        guestDisplayName || undefined,
        guestRoleHeadline || undefined
      );
      if (!verified.valid) {
        setGuestVerifyError('Mã mời diễn giả không hợp lệ hoặc đã hết hạn.');
        return;
      }
      setGuestMeta({
        sessionId: verified.sessionId,
        cohortId: verified.cohortId,
        cohortName: verified.cohortName,
        cohortCode: verified.cohortCode,
        sessionTitle: verified.sessionTitle,
        hostInstructorName: verified.hostInstructorName,
        guestRoleLabel: verified.guestRoleLabel,
        livekit: verified.livekit,
      });
      if (!guestDisplayName) {
        setGuestDisplayName('Diễn giả Khách mời');
      }
      setJoinedAsVerifiedGuest(true);
      setGuestMode(false);
    } catch {
      setGuestVerifyError('Mã mời diễn giả không hợp lệ hoặc đã hết hạn.');
    } finally {
      setIsVerifyingGuest(false);
    }
  };

  // Real-time online participants ONLY (combining SSE online presence + LiveKit WebRTC participants + self)
  const uniqueParticipants = useMemo(() => {
    const kickedSet = new Set(runtimeState.kickedIdentities || []);
    const mergedSource: LiveParticipantItem[] = [
      ...(runtimeState.activeParticipants && runtimeState.activeParticipants.length > 0
        ? runtimeState.activeParticipants
        : roomData?.participants ?? []),
      ...livekitRemoteParticipants,
    ];

    if (currentAccountId) {
      mergedSource.unshift({
        accountId: currentAccountId,
        fullName:
          currentUser?.fullName ||
          guestDisplayName ||
          (isHost ? activeSession?.hostInstructorName || 'Giảng viên' : 'Học viên'),
        role: isHost ? 'INSTRUCTOR' : 'STUDENT',
        roleLabel: isHost ? 'Giảng viên' : 'Học viên',
        isHost,
      });
    }

    const seen = new Set<string>();
    const result: LiveParticipantItem[] = [];

    for (const p of mergedSource) {
      const cleanId = String(p.accountId || '').replace(/^acc-/, '').trim();
      if (!cleanId && !p.fullName) continue;
      if (kickedSet.has(cleanId) || kickedSet.has(`acc-${cleanId}`)) continue;
      if (cleanId && seen.has(cleanId)) continue;
      const nameKey = `${p.isHost ? 'host' : 'member'}-${p.fullName.trim().toLowerCase()}`;
      if (seen.has(nameKey)) continue;

      if (cleanId) seen.add(cleanId);
      seen.add(nameKey);
      result.push({
        ...p,
        accountId: cleanId || p.accountId,
      });
    }

    return result.sort((a, b) => {
      if (a.isHost && !b.isHost) return -1;
      if (!a.isHost && b.isHost) return 1;
      return 0;
    });
  }, [
    runtimeState.activeParticipants,
    runtimeState.kickedIdentities,
    roomData?.participants,
    livekitRemoteParticipants,
    currentAccountId,
    currentUser?.fullName,
    guestDisplayName,
    isHost,
    activeSession?.hostInstructorName,
  ]);

  // ============================================================================
  // 1. MÀN HÌNH THAM GIA CHO DIỄN GIẢ KHÁCH MỜI (/live/guest)
  // ============================================================================
  if (guestMode) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-xl w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-6 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 text-emerald-600 dark:text-emerald-400 text-xs font-bold">
              <UserPlus className="w-4 h-4" />
              <span>Tham gia với tư cách Diễn giả khách mời</span>
            </span>
            <button
              type="button"
              onClick={() => navigate('/app')}
              className="text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              Quay lại
            </button>
          </div>

          <div className="space-y-1.5">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              Vào Phòng học Trực tuyến 3T Academy
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Nhập mã mời từ Giảng viên (nếu có) và kiểm tra Camera, Micro trước khi vào lớp.
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Mã mời Khách mời (để trống nếu vào buổi học đang diễn ra)
              </label>
              <input
                type="text"
                value={guestInviteToken}
                onChange={(e) => setGuestInviteToken(e.target.value)}
                placeholder="Dán mã mời từ giảng viên (tùy chọn)..."
                className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:border-emerald-500 text-xs text-slate-900 dark:text-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Họ và tên hiển thị:
              </label>
              <input
                type="text"
                value={guestDisplayName}
                onChange={(e) => setGuestDisplayName(e.target.value)}
                placeholder="Nhập họ tên của bạn..."
                className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:border-emerald-500 text-sm text-slate-900 dark:text-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Chức danh / Đơn vị công tác:
              </label>
              <input
                type="text"
                value={guestRoleHeadline}
                onChange={(e) => setGuestRoleHeadline(e.target.value)}
                placeholder="VD: Chuyên gia AI / Kỹ sư Dữ liệu"
                className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:border-emerald-500 text-sm text-slate-900 dark:text-white focus:outline-none"
              />
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
              {webcamActive && (
                <video
                  ref={guestVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-44 rounded-lg object-cover border border-emerald-500 bg-slate-900"
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <AvatarWithFallback
                    name={guestDisplayName || 'Khách mời'}
                    className="w-10 h-10 rounded-full ring-2 ring-emerald-500"
                  />
                  <div className="text-xs">
                    <div className="font-bold text-slate-900 dark:text-white">
                      {guestDisplayName || 'Diễn giả Khách mời'}
                    </div>
                    <div className="text-emerald-600 dark:text-emerald-400">
                      {guestRoleHeadline || 'Khách mời danh dự'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleToggleCamera()}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                      camOn
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-emerald-600 text-white hover:bg-emerald-700'
                    }`}
                  >
                    {camOn ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5" />}
                    <span>{camOn ? 'Camera: Đang bật' : 'Bật Camera'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleMic()}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                      micOn
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-600'
                    }`}
                  >
                    {micOn ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                    <span>{micOn ? 'Mic: Đang bật' : 'Bật Mic'}</span>
                  </button>
                </div>
              </div>

              {mediaNotice && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400">{mediaNotice}</p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleVerifyAndJoinGuestStage()}
            disabled={isVerifyingGuest}
            className="w-full py-3.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
          >
            {isVerifyingGuest ? 'Đang kiểm tra thông tin...' : 'Tham gia phòng học ngay →'}
          </button>
          {guestVerifyError && (
            <p className="text-xs text-rose-600 text-center">{guestVerifyError}</p>
          )}
        </div>
      </div>
    );
  }

  // ============================================================================
  // 2. LOADING STATE
  // ============================================================================
  if (roomLoading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 rounded-full border-2 border-emerald-600 border-t-transparent animate-spin mx-auto" />
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            Đang vào phòng học trực tuyến...
          </p>
        </div>
      </div>
    );
  }

  // ============================================================================
  // 3. ERROR / 403 ACCESS CHECK / KICKED STATE
  // ============================================================================
  if (roomError && !joinedAsVerifiedGuest) {
    const isKicked = roomError.code === 'KICKED_FROM_SESSION';
    const isForbidden =
      roomError.status === 403 || roomError.code === 'NOT_ENROLLED_IN_COHORT';
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-lg w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center space-y-4 shadow-sm">
          <div className="text-xs font-bold text-amber-600 dark:text-amber-400">
            {isKicked
              ? 'ĐÃ RỜI KHỎI PHÒNG HỌC'
              : isForbidden
                ? 'CHƯA GHI DANH LỚP HỌC NÀY'
                : 'KHÔNG THỂ KẾT NỐI PHÒNG HỌC'}
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            {isKicked
              ? 'Bạn đã được mời ra khỏi phòng học trực tuyến'
              : isForbidden
                ? `Bạn chưa đăng ký lớp ${roomError.cohortName || 'này'}`
                : 'Không thể tải phòng học trực tuyến'}
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            {isKicked
              ? roomError.message
              : isForbidden
                ? `Phòng học trực tuyến chỉ dành cho Học viên chính thức của lớp${
                    roomError.cohortCode ? ` (${roomError.cohortCode})` : ''
                  }, Giảng viên phụ trách hoặc Khách mời có mã tham gia.`
                : roomError.message}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {!isForbidden && !isKicked ? (
              <button
                type="button"
                onClick={() => void loadRoom()}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Thử kết nối lại</span>
              </button>
            ) : !isKicked ? (
              <button
                type="button"
                onClick={() => navigate('/courses')}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                Xem Khóa học &amp; Đăng ký →
              </button>
            ) : null}
            {!isKicked && (
              <button
                type="button"
                onClick={() => setGuestMode(true)}
                className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Tham gia với tư cách Khách mời
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/app')}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              Về trang học tập
            </button>
          </div>
        </div>
      </div>
    );
  }

  const sessionTitle = activeSession?.title || guestMeta?.sessionTitle || `Buổi ${sessionId}`;
  const sessionOrder = activeSession?.sessionOrder || 1;
  const cohortName = activeCohort?.name || guestMeta?.cohortName || 'Lớp học 3T Academy';
  const cohortCode = activeCohort?.code || guestMeta?.cohortCode || '';
  const hostName = activeSession?.hostInstructorName || guestMeta?.hostInstructorName || 'Giảng viên';
  const playableVideoUrl = roomData?.video?.videoUrl || '';
  const selfName = currentUser?.fullName || guestDisplayName || 'Thành viên';
  const isRecording = Boolean(runtimeState.recording?.isRecording);

  // ============================================================================
  // 4. PHÒNG CHỜ HOẶC THÔNG BÁO KẾT THÚC DÀNH CHO HỌC VIÊN KHI GIẢNG VIÊN CHƯA BẬT LIVE
  // ============================================================================
  if (!isHost && !joinedAsVerifiedGuest && sessionStatus !== 'LIVE') {
    const isEnded = sessionStatus === 'REPLAY_READY';
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-2xl w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-6 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span
              className={`inline-flex items-center gap-2 px-3 py-1 rounded-md text-xs font-bold ${
                isEnded
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>
                {isEnded
                  ? 'BUỔI HỌC TRỰC TUYẾN ĐÃ KẾT THÚC'
                  : 'PHÒNG CHỜ LỚP HỌC · ĐANG CHỜ GIẢNG VIÊN MỞ PHÒNG'}
              </span>
            </span>

            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {cohortName} {cohortCode ? `(${cohortCode})` : ''}
            </span>
          </div>

          <div className="space-y-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              Buổi {sessionOrder}: {sessionTitle}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {isEnded
                ? `Giảng viên ${hostName} đã kết thúc phiên học trực tuyến của buổi học này. Bạn có thể chuyển sang xem Video bài giảng và làm bài kiểm tra củng cố.`
                : `Giảng viên ${hostName} hiện chưa bật phát trực tuyến cho buổi học này. Hệ thống sẽ tự động đưa bạn vào lớp ngay khi Giảng viên mở phòng.`}
            </p>
          </div>

          {!isEnded && (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                Kiểm tra Camera &amp; Micro trước khi vào lớp
              </div>

              {webcamActive && localVideoStream ? (
                <div className="relative aspect-video max-h-56 w-full rounded-xl overflow-hidden bg-slate-900 border border-slate-300 dark:border-slate-700">
                  <LocalMediaStreamView
                    stream={localVideoStream}
                    muted
                    mirrored
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute bottom-2 left-2 px-2.5 py-1 rounded bg-black/65 text-[11px] text-white font-medium">
                    {selfName} (Xem trước Camera)
                  </div>
                </div>
              ) : (
                <div className="py-6 rounded-xl bg-slate-900 text-white flex flex-col items-center justify-center gap-2">
                  <AvatarWithFallback name={selfName} className="w-14 h-14 rounded-full" />
                  <span className="text-xs text-slate-300">
                    Camera đang tắt · Bạn có thể bật thử trước khi vào phòng
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void handleToggleMic()}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                    micOn
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {micOn ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5 text-rose-500" />}
                  <span>{micOn ? 'Micro: Đang bật' : 'Thử bật Micro'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleToggleCamera()}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                    camOn
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {camOn ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5 text-rose-500" />}
                  <span>{camOn ? 'Camera: Đang bật' : 'Thử bật Camera'}</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() =>
                navigate(
                  activeSession?.cohortId
                    ? `/app/cohorts/${activeSession.cohortId}`
                    : '/app'
                )
              }
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              ← Quay về lộ trình lớp học
            </button>

            <div className="flex flex-wrap items-center gap-2.5">
              {!isEnded && (
                <button
                  type="button"
                  onClick={() => void loadRoom()}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Kiểm tra lại trạng thái</span>
                </button>
              )}

              {activeSession?.cohortId && (
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/app/cohorts/${activeSession.cohortId}/sessions/${activeSession.id}`)
                  }
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                >
                  <PlayCircle className="w-4 h-4" />
                  <span>Xem Video bài giảng &amp; Tài liệu →</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // 5. MAIN GOOGLE MEET / ZOOM CLASSROOM WORKSPACE
  // ============================================================================
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col justify-between pb-8">
      {/* Hidden audio output container for remote audio tracks */}
      <div ref={remoteAudioContainerRef} className="hidden" />

      {/* Top Classroom Header */}
      <header className="px-6 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {sessionStatus === 'LIVE' ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-bold shrink-0">
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
              <span>Đang diễn ra</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-xs font-semibold shrink-0">
              <Radio className="w-3.5 h-3.5 text-amber-600" />
              <span>Phòng đang đóng với học viên</span>
            </span>
          )}

          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
              {cohortName} · Buổi {sessionOrder}: {sessionTitle}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {cohortCode ? `${cohortCode} · ` : ''}
              Giảng viên phụ trách:{' '}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">
                {hostName}
              </strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {playableVideoUrl && activeSession?.cohortId && (
            <button
              type="button"
              onClick={() =>
                navigate(`/app/cohorts/${activeSession.cohortId}/sessions/${activeSession.id}`)
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <PlayCircle className="w-3.5 h-3.5 text-emerald-600" />
              <span>Xem video bài giảng</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setRightTab('PARTICIPANTS')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer tabular-nums"
          >
            <Users className="w-3.5 h-3.5 text-emerald-600" />
            <span>{uniqueParticipants.length} đang trong phòng</span>
          </button>
        </div>
      </header>

      {/* Pre-Live Notice Bar for Instructor when room is not yet open to students */}
      {isHost && sessionStatus !== 'LIVE' && (
        <div className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 px-6 py-2.5">
          <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 font-medium">
              <Radio className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Phòng học hiện đang ở chế độ chuẩn bị (học viên chưa thấy phòng Live). Bấm{' '}
                <strong>Mở phòng &amp; Bắt đầu Live</strong> để học viên vào lớp.
              </span>
            </div>
            <button
              type="button"
              disabled={isUpdatingHostState}
              onClick={() => void handleUpdateHostBroadcast({ status: 'LIVE' })}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-xs cursor-pointer disabled:opacity-60"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Mở phòng &amp; Bắt đầu Live</span>
            </button>
          </div>
        </div>
      )}

      {/* Main 2-Column Workspace: Left Video Stage & Control Dock (8 cols) + Right Panel (4 cols) */}
      <div className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: VIDEO STAGE & GOOGLE MEET / ZOOM BOTTOM CONTROL BAR */}
        <div className="lg:col-span-8 space-y-3.5">
          <LiveKitClassroomStage
            sessionId={activeSessionId}
            sessionOrder={sessionOrder}
            sessionTitle={sessionTitle}
            sessionStatus={sessionStatus}
            cohortCode={cohortCode}
            hostName={hostName}
            selfName={selfName}
            selfAccountId={currentAccountId}
            selfRoleLabel={
              isHost
                ? 'Giảng viên phụ trách'
                : joinedAsVerifiedGuest
                  ? 'Diễn giả khách mời'
                  : 'Học viên'
            }
            isHost={isHost}
            livekitConnected={livekitConnected}
            livekitConnecting={livekitConnecting}
            stageViewMode={stageViewMode}
            onChangeStageViewMode={setStageViewMode}
            webcamActive={webcamActive}
            camOn={camOn}
            micOn={micOn}
            screenSharing={screenSharing}
            handRaised={handRaised}
            localVideoStream={localVideoStream}
            screenShareStream={screenShareStream}
            remoteVideoTracks={remoteVideoTracks}
            hostWebRtcCameraStream={hostWebRtcCameraStream}
            hostWebRtcScreenStream={hostWebRtcScreenStream}
            hostMediaState={runtimeState.hostMedia}
            activeSpeakerIdentities={activeSpeakerIdentities}
            mutedIdentities={runtimeState.mutedIdentities || []}
            raisedHands={runtimeState.raisedHands}
            participants={uniqueParticipants}
            recordingState={runtimeState.recording}
            recordingElapsedSec={recordingElapsedSec}
            isRecordingBusy={isRecordingBusy}
            floatingReactions={floatingReactions}
            onToggleCamera={() => void handleToggleCamera()}
            onToggleMic={() => void handleToggleMic()}
            onToggleScreenShare={() => void handleToggleScreenShare()}
            onMuteParticipant={(targetIdentity, studentName) =>
              void handleMuteParticipant(targetIdentity, studentName)
            }
            onKickParticipant={(targetIdentity, studentName) =>
              void handleKickParticipant(targetIdentity, studentName)
            }
            onStartRecording={() => void handleStartRecording()}
            onStopRecording={() => void handleStopRecording()}
          />

          {/* =================================================================
              2-STEP RECORDING CONFIRMATION PANEL (PREVIEW + SAVE TO R2 OR DISCARD)
              Hiển thị ngay sau khi Giảng viên bấm "Dừng ghi hình" để Giảng viên
              xem thử bản ghi và quyết định Lưu (MP4) hay Hủy bỏ!
          ================================================================= */}
          {isHost && pendingRecording && (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border-2 border-emerald-500 p-4 sm:p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="inline-flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                    <Video className="w-4 h-4 text-emerald-600" />
                    <span>XÁC NHẬN BẢN GHI VỪA QUAY · CHỌN LƯU HOẶC HỦY BỎ</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    Thời lượng: <strong>{formatDurationClock(pendingRecording.durationSec)}</strong> · Dung lượng:{' '}
                    <strong>{(pendingRecording.sizeBytes / (1024 * 1024)).toFixed(2)} MB</strong> · Định dạng: MP4
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={isUploadingRecording}
                    onClick={() => void handleSavePendingRecording()}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <Save className="w-4 h-4" />
                    <span>
                      {isUploadingRecording
                        ? 'Đang lưu bản ghi lên hệ thống...'
                        : 'Lưu bản ghi (MP4)'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={isUploadingRecording}
                    onClick={handleDiscardPendingRecording}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/50 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Không lưu (Hủy bản ghi)</span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl overflow-hidden bg-black border border-slate-200 dark:border-slate-800 max-h-64 flex items-center justify-center">
                <video
                  src={pendingRecording.previewUrl}
                  controls
                  playsInline
                  className="w-full max-h-60 object-contain"
                />
              </div>
            </div>
          )}

          {mediaNotice && (
            <div className="px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2">
              <span>{mediaNotice}</span>
              <button
                type="button"
                onClick={() => setMediaNotice(null)}
                className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
              >
                Đóng
              </button>
            </div>
          )}

          {/* =================================================================
              BALANCED 3-ZONE GOOGLE MEET / ZOOM BOTTOM CONTROL BAR
          ================================================================= */}
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-4 py-3 shadow-xs grid grid-cols-1 xl:grid-cols-12 items-center gap-3">
            {/* LEFT ZONE: Session & Role Info */}
            <div className="xl:col-span-3 flex items-center justify-between xl:justify-start gap-2.5 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    sessionStatus === 'LIVE' ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                  }`}
                />
                <div className="truncate">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                    {cohortCode || `Buổi ${sessionOrder}`}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {isHost ? 'Giảng viên chủ trì' : `Học viên · ${selfName}`}
                  </div>
                </div>
              </div>
            </div>

            {/* CENTER ZONE: Symmetrical Media & Classroom Controls (Google Meet / Zoom style) */}
            <div className="xl:col-span-6 flex flex-wrap items-center justify-center gap-2">
              {/* 1. Microphone Toggle */}
              <button
                type="button"
                onClick={() => void handleToggleMic()}
                title={micOn ? 'Tắt Micro' : 'Bật Micro'}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  micOn
                    ? 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700'
                    : 'bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                }`}
              >
                {micOn ? (
                  <Mic className="w-4 h-4 text-emerald-600" />
                ) : (
                  <MicOff className="w-4 h-4 text-rose-600" />
                )}
                <span>{micOn ? 'Tắt Mic' : 'Bật Mic'}</span>
              </button>

              {/* 2. Camera Toggle */}
              <button
                type="button"
                onClick={() => void handleToggleCamera()}
                title={camOn ? 'Tắt Camera' : 'Bật Camera'}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  camOn
                    ? 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700'
                    : 'bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                }`}
              >
                {camOn ? (
                  <Video className="w-4 h-4 text-emerald-600" />
                ) : (
                  <VideoOff className="w-4 h-4 text-rose-600" />
                )}
                <span>{camOn ? 'Tắt Cam' : 'Bật Cam'}</span>
              </button>

              {/* 3. Screen Share Toggle */}
              <button
                type="button"
                onClick={() => void handleToggleScreenShare()}
                title={screenSharing ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình'}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  screenSharing
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                    : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                }`}
              >
                <MonitorUp className="w-4 h-4" />
                <span>{screenSharing ? 'Dừng chia sẻ' : 'Chia sẻ màn hình'}</span>
              </button>

              {/* 4. Role-Specific Action: Hand Raise (Student) OR Recording (Instructor) */}
              {!isHost ? (
                <button
                  type="button"
                  onClick={() => void handleToggleHandRaise()}
                  title={handRaised ? 'Hạ tay xuống' : 'Giơ tay phát biểu'}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    handRaised
                      ? 'bg-amber-500 hover:bg-amber-600 text-slate-950 shadow-xs'
                      : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <Hand className="w-4 h-4" />
                  <span>{handRaised ? 'Hạ tay' : 'Giơ tay'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isRecordingBusy}
                  onClick={() =>
                    isRecording ? void handleStopRecording() : void handleStartRecording()
                  }
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50 ${
                    isRecording
                      ? 'bg-rose-600 hover:bg-rose-700 text-white'
                      : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {isRecording ? (
                    <Square className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Radio className="w-4 h-4 text-rose-600" />
                  )}
                  <span>{isRecording ? 'Dừng ghi hình' : 'Ghi hình'}</span>
                </button>
              )}

              {/* 5. Quick Reactions Pill */}
              <div className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => void handleSendReaction('❤️ Thả tim')}
                  title="Thả tim"
                  className="px-2 py-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                >
                  ❤️
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendReaction('👏 Vỗ tay')}
                  title="Vỗ tay"
                  className="px-2 py-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                >
                  👏
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendReaction('🌟 Dễ hiểu')}
                  title="Dễ hiểu"
                  className="px-2 py-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                >
                  🌟
                </button>
              </div>

              {/* 6. Stage / Grid Layout Toggle */}
              <button
                type="button"
                onClick={() =>
                  setStageViewMode((prev) => (prev === 'STAGE' ? 'GRID' : 'STAGE'))
                }
                title="Đổi bố cục hiển thị"
                className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
              >
                {stageViewMode === 'STAGE' ? (
                  <>
                    <Grid className="w-4 h-4 text-emerald-600" />
                    <span className="hidden sm:inline">Lưới</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-4 h-4 text-emerald-600" />
                    <span className="hidden sm:inline">Màn hình chính</span>
                  </>
                )}
              </button>
            </div>

            {/* RIGHT ZONE: End / Leave Room Controls */}
            <div className="xl:col-span-3 flex items-center justify-end gap-2">
              {isHost && sessionStatus === 'LIVE' && (() => {
                const hasSavedRecording = Boolean(
                  (activeSession?.videoR2Key || '').trim() ||
                    (runtimeState.recording?.publicUrl || '').trim()
                );
                return (
                  <button
                    type="button"
                    disabled={isUpdatingHostState}
                    onClick={() =>
                      void handleUpdateHostBroadcast({
                        status: hasSavedRecording ? 'REPLAY_READY' : 'SCHEDULED',
                      })
                    }
                    title={
                      hasSavedRecording
                        ? 'Kết thúc buổi học trực tuyến và xuất bản bản ghi video cho học viên'
                        : 'Đóng phòng học trực tuyến (chưa lưu video nên buổi học sẽ quay về trạng thái chưa diễn ra)'
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <PhoneOff className="w-4 h-4" />
                    <span>{hasSavedRecording ? 'Kết thúc Live' : 'Đóng phòng Live'}</span>
                  </button>
                );
              })()}

              {isHost && sessionStatus !== 'LIVE' && (
                <button
                  type="button"
                  disabled={isUpdatingHostState}
                  onClick={() => void handleUpdateHostBroadcast({ status: 'LIVE' })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Mở phòng Live</span>
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  navigate(
                    role === 'INSTRUCTOR'
                      ? '/teach'
                      : role === 'ADMIN'
                        ? '/admin'
                        : activeSession?.cohortId
                          ? `/app/cohorts/${activeSession.cohortId}`
                          : '/app'
                  )
                }
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                  isHost
                    ? 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
                    : 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs'
                }`}
              >
                <LogOut className="w-4 h-4" />
                <span>{isHost ? 'Rời phòng' : 'Rời phòng học'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT INTERACTIVE PANEL (4 COLS) */}
        <aside className="lg:col-span-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col overflow-hidden">
          <div className="grid grid-cols-4 gap-1 p-1.5 bg-slate-100 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setRightTab('CHAT')}
              className={`py-2 px-1 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                rightTab === 'CHAT'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5 shrink-0" />
              <span>Trò chuyện</span>
            </button>

            <button
              type="button"
              onClick={() => setRightTab('QA')}
              className={`py-2 px-1 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                rightTab === 'QA'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Hỏi đáp ({qaList.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setRightTab('LIVE_SUMMARY')}
              className={`py-2 px-1 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                rightTab === 'LIVE_SUMMARY'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>Tài liệu</span>
            </button>

            <button
              type="button"
              onClick={() => setRightTab('PARTICIPANTS')}
              className={`py-2 px-1 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                rightTab === 'PARTICIPANTS'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span>Thành viên ({uniqueParticipants.length})</span>
            </button>
          </div>

          {/* TAB 1: TRÒ CHUYỆN */}
          {rightTab === 'CHAT' && (
            <div className="p-4 flex flex-col justify-between space-y-4 min-h-[480px]">
              <div className="space-y-2.5 overflow-y-auto max-h-[380px] pr-1">
                {chatMessages.length === 0 ? (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400 text-center">
                    Chưa có tin nhắn nào. Hãy gửi lời chào tới giảng viên và cả lớp!
                  </div>
                ) : (
                  chatMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 dark:text-white truncate">
                          {msg.senderName || msg.sender}{' '}
                          {(msg.isStaff || msg.roleLabel) && (
                            <span className="ml-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                              · {msg.roleLabel || msg.senderRole}
                            </span>
                          )}
                        </span>
                        <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
                          {msg.timeLabel || msg.time}
                        </span>
                      </div>
                      <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                        {msg.text}
                      </p>
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={handleSendChat}
                className="flex gap-2 pt-2 border-t border-slate-200 dark:border-slate-800"
              >
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Nhắn tin trao đổi cùng lớp học..."
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="submit"
                  aria-label="Gửi tin nhắn"
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          )}

          {/* TAB 2: HỎI ĐÁP */}
          {rightTab === 'QA' && (
            <div className="p-4 flex flex-col justify-between space-y-4 min-h-[480px]">
              <div className="space-y-3 overflow-y-auto max-h-[360px] pr-1">
                {qaList.length === 0 ? (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400 text-center">
                    Chưa có câu hỏi nào trong buổi học này.
                  </div>
                ) : (
                  qaList.map((item) => (
                    <div
                      key={item.id}
                      className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-700 dark:text-slate-300 truncate">
                          {item.author} · {item.time}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleUpvoteQa(item.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 font-bold cursor-pointer shrink-0 tabular-nums"
                        >
                          <Heart className="w-3 h-3 fill-current" />
                          <span>{item.votes}</span>
                        </button>
                      </div>
                      <p className="text-slate-900 dark:text-white font-medium leading-relaxed">
                        {item.question}
                      </p>
                      {item.answeredByInstructor && (
                        <div className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Giảng viên đã giải đáp</span>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={handleAskQa}
                className="flex gap-2 pt-2 border-t border-slate-200 dark:border-slate-800"
              >
                <input
                  type="text"
                  value={newQaText}
                  onChange={(e) => setNewQaText(e.target.value)}
                  placeholder="Đặt câu hỏi cho Giảng viên..."
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="submit"
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  Gửi câu hỏi
                </button>
              </form>
            </div>
          )}

          {/* TAB 3: TÀI LIỆU & TÓM TẮT BUỔI HỌC */}
          {rightTab === 'LIVE_SUMMARY' && (() => {
            const hasSavedVideo = Boolean((activeSession?.videoR2Key || '').trim());
            const outlineText = (activeSession?.aiSummaryMd || '')
              .replace(/^#+\s*/gm, '')
              .trim();

            return (
              <div className="p-4 space-y-4 min-h-[480px] overflow-y-auto max-h-[540px]">
                <button
                  type="button"
                  onClick={() => void handleRequestLateJoinSummary()}
                  disabled={isGeneratingSummary}
                  className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
                >
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>
                    {isGeneratingSummary
                      ? 'Đang tổng hợp diễn biến phòng học...'
                      : 'Tóm tắt nhanh diễn biến buổi học'}
                  </span>
                </button>

                {lateJoinAiSummaryText && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-slate-800 dark:text-emerald-100 leading-relaxed whitespace-pre-line">
                    {lateJoinAiSummaryText}
                  </div>
                )}

                {outlineText && (
                  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
                    <div className="font-bold text-slate-800 dark:text-slate-200">
                      Đề cương &amp; Mục tiêu buổi học:
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                      {outlineText}
                    </p>
                  </div>
                )}

                {roomData?.attachments && roomData.attachments.length > 0 ? (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Tài liệu đính kèm ({roomData.attachments.length}):
                    </div>
                    {roomData.attachments.map((att) => (
                      <a
                        key={att.id}
                        href={att.downloadUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 flex items-center justify-between gap-2 text-xs transition-colors"
                      >
                        <span className="truncate font-semibold text-slate-800 dark:text-slate-200">
                          {att.title}
                        </span>
                        <Download className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      </a>
                    ))}
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    Chưa có tệp tài liệu đính kèm riêng cho buổi học này.
                  </div>
                )}

                {hasSavedVideo && roomData?.transcript && roomData.transcript.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Mốc nội dung từ bản ghi bài giảng:
                    </div>
                    {roomData.transcript.map((line, idx) => (
                      <div
                        key={line.id || idx}
                        className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1 text-xs"
                      >
                        <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                          <span>Mốc {line.timeLabel}</span>
                          {line.slidePage != null && line.slidePage > 0 && (
                            <span>Trang {line.slidePage}</span>
                          )}
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                          {line.text}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          {/* TAB 4: THÀNH VIÊN ĐANG TRONG PHÒNG HỌC & ĐIỀU PHỐI HỌC VIÊN */}
          {rightTab === 'PARTICIPANTS' && (
            <div className="p-4 space-y-4 min-h-[480px] overflow-y-auto max-h-[540px]">
              {runtimeState.raisedHands.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                    <Hand className="w-3.5 h-3.5 text-amber-600" />
                    <span>Học viên đang giơ tay ({runtimeState.raisedHands.length})</span>
                  </div>
                  {runtimeState.raisedHands.map((h) => (
                    <div
                      key={h.accountId}
                      className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-center justify-between text-xs"
                    >
                      <span className="font-bold text-amber-900 dark:text-amber-200">
                        {h.fullName}
                      </span>
                      <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        Xin phát biểu
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span>Đang có mặt trực tuyến ({uniqueParticipants.length})</span>
                  </div>
                </div>

                {uniqueParticipants.map((p) => {
                  const isMe =
                    p.accountId === currentAccountId ||
                    (isHost && p.isHost);
                  const isMutedStudent =
                    !p.isHost &&
                    ((runtimeState.mutedIdentities || []).includes(p.accountId) ||
                      (runtimeState.mutedIdentities || []).includes(`acc-${p.accountId}`));

                  return (
                    <div
                      key={p.accountId}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <AvatarWithFallback
                          name={p.fullName}
                          className="w-8 h-8 rounded-full shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 dark:text-white truncate">
                            {p.fullName}
                            {isMe ? ' (Bạn)' : ''}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {p.isHost ? 'Giảng viên phụ trách' : p.roleLabel || 'Học viên'}
                            {isMutedStudent ? ' · Đã tắt mic' : ' · Đang trực tuyến'}
                          </div>
                        </div>
                      </div>

                      {p.isHost ? (
                        <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                          Giảng viên
                        </span>
                      ) : isHost ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              void handleMuteParticipant(`acc-${p.accountId}`, p.fullName)
                            }
                            title="Tắt micro của học viên này"
                            className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-amber-50 dark:hover:bg-amber-950/50 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:text-amber-700 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <MicOff className="w-3 h-3 text-amber-600" />
                            <span>Tắt mic</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleKickParticipant(`acc-${p.accountId}`, p.fullName)
                            }
                            title="Mời học viên này ra khỏi phòng"
                            className="px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-600 text-rose-600 dark:text-rose-300 hover:text-white border border-rose-200 dark:border-rose-800 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <UserX className="w-3 h-3" />
                            <span>Mời ra</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};
