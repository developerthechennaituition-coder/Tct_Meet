import React, { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import LiveCaptions from "./LiveCaptions";
import {
  BackgroundProcessor,
  supportsBackgroundProcessors,
} from "@livekit/track-processors";
import WhisperCaptions from "./WhisperCaptions";
import { api } from "../api";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  StartAudio,
  VideoTrack,
  useConnectionQualityIndicator,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks,
} from "@livekit/components-react";
import {
  Track,
  RoomEvent,
  DisconnectReason,
  VideoPresets,
  createLocalVideoTrack,
} from "livekit-client";
import ClassWhiteboard from "../whiteboard/ClassWhiteboard";
import { useClassBoard } from "../whiteboard/useClassBoard";
import { HostPanelTools, HostRowActions, lastServerNotice, useModerationNotices } from "./HostControls";
import FilesPanel, { FILES_TOPIC } from "./FilesPanel";
import PreJoin from "./PreJoin";
import { PollsPanel, RecordingSign, StaffPanel, StudentPollCard, STAFF_TOPIC, useRecordingSign, useServerTopic } from "./ClassTools";
import { useNetworkGuard } from "../room/useNetworkGuard";
import { isBad, qualityBars, qualityLabel } from "../room/network";
import { BACKGROUNDS, DEFAULT_BACKGROUND, isPhoneOrTablet, processorOptions, saveBackground, savedBackground } from "../room/backgrounds";
import { BOARD_KEY, NO_PIN, camKey, effectivePin, galleryLayout, screenKey, stageLayout } from "../room/stage";
import { usePins } from "../room/usePins";

// Camera quality (2026-12-13): HD 1280x720 at 30 frames a second, top layer up to 2 Mbps (LiveKit's own default is
// 1.7 Mbps). Simulcast keeps 180p / 360p copies, so small tiles and weak connections still get a light picture.
export const CAMERA_CAPTURE = { resolution: { width: 1280, height: 720, frameRate: 30 } };
export const CAMERA_PUBLISH = {
  simulcast: true,
  videoEncoding: { maxBitrate: 2_000_000, maxFramerate: 30 },
  videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
};

// Pin for me / pin for everyone (2026-12-13): { pins, isHost, pinnedKey } given by MeetingContent to tiles.
const PinContext = React.createContext(null);

// Screen sharing needs getDisplayMedia: phones and tablets (Android Chrome, iPhone/iPad Safari) do not have it.
const CAN_SHARE_SCREEN = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getDisplayMedia);

// 2026-12-13 scattering emojis: each reaction starts at a random place along the bottom and floats up on its own path
// (sideways drift, height, tilt, size), so many reactions spread across the screen instead of stacking in the middle.
export function scatterSpot(random = Math.random) {
  const between = (min, max) => Math.round(min + random() * (max - min));
  return {
    left: between(8, 92), // % from the left of the video area
    drift: between(-90, 90), // px sideways while rising
    rise: between(220, 460), // px upwards
    spin: between(-25, 25), // degrees of tilt at the end
    size: between(36, 56), // px
  };
}

// Why the class closed on this screen (2026-12-13). null = the person left themselves: go back home as before.
export function disconnectText(reason) {
  switch (reason) {
    case undefined:
    case DisconnectReason.CLIENT_INITIATED:
      return null;
    case DisconnectReason.DUPLICATE_IDENTITY:
      return "You joined this class from another tab, browser or device with the same account, so this window was closed. Use only one window – close the other one, then click Try again here.";
    case DisconnectReason.ROOM_DELETED:
    case DisconnectReason.ROOM_CLOSED:
      return "This class has been closed.";
    case DisconnectReason.SERVER_SHUTDOWN:
      return "The class server restarted. Wait a moment, then click Try again.";
    default:
      // JOIN_FAILURE, SIGNAL_CLOSE, CONNECTION_TIMEOUT, MEDIA_FAILURE, STATE_MISMATCH, UNKNOWN_REASON …
      return `The connection to the class was lost (code ${reason}). If this keeps happening a few seconds after joining, your network is probably blocking video calls – for example office, school or hostel Wi-Fi, a firewall or a VPN. Try mobile data or another Wi-Fi, then click Try again.`;
  }
}

const DEVICE_ERRORS = ["NotAllowedError", "NotReadableError", "NotFoundError", "OverconstrainedError", "AbortError", "SecurityError"];

export function isDeviceError(err) {
  const name = String(err?.name || "");
  if (DEVICE_ERRORS.includes(name)) return true;
  // LiveKit device failures: "PermissionDenied", "NotFound", "DeviceInUse"
  return ["PermissionDenied", "NotFound", "DeviceInUse"].includes(name) || /permission|device|getUserMedia|could not start (video|audio)/i.test(String(err?.message || ""));
}

export function deviceNoticeText(err) {
  const name = String(err?.name || "");
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDenied") {
    return "Your browser blocked the camera or microphone. Click the lock icon next to the web address, allow them, then turn them on with the buttons below.";
  }
  if (name === "NotReadableError" || name === "AbortError" || name === "DeviceInUse") {
    return "Your camera or microphone is being used by another app. Close it, then turn them on with the buttons below.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotFound") {
    return "No camera or microphone was found. Connect one, then turn it on with the buttons below.";
  }
  return "Your camera or microphone could not start. You are in the class – try turning them on with the buttons below.";
}

function SignalBars({ quality }) {
  const bars = qualityBars(quality);
  return (
    <span className={`tct-signal q-${quality}`} aria-hidden="true">
      {[1, 2, 3].map((n) => (
        <i key={n} className={n <= bars ? "on" : ""} style={{ height: `${n * 4 + 2}px` }} />
      ))}
    </span>
  );
}

import "@livekit/components-styles";
import "../styles.css";

/* =========================================================
   HELPERS
========================================================= */

function initials(name = "User") {
  const parts = name.trim().split(/\s+/).filter(Boolean);

  if (!parts.length) return "U";

  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }

  return (
    parts[0].charAt(0) +
    parts[parts.length - 1].charAt(0)
  ).toUpperCase();
}

function displayName(participant) {
  return (
    participant?.name ||
    participant?.identity ||
    "Participant"
  );
}

/* =========================================================
   ICONS
   Large professional SVG icons.
========================================================= */

const Icon = ({ children, size = 22, stroke = 2 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={stroke}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const ChevronDownIcon = () => (
  <Icon size={14} stroke={2.5}>
    <path d="m6 9 6 6 6-6" />
  </Icon>
);

const MicIcon = ({ off = false }) => (
  <Icon>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0" />
    <path d="M12 18v3" />
    <path d="M8 21h8" />
    {off && <path d="M4 4l16 16" />}
  </Icon>
);

const CameraIcon = ({ off = false }) => (
  <Icon>
    <rect x="3" y="6" width="13" height="12" rx="2" />
    <path d="M16 10l5-3v10l-5-3z" />
    {off && <path d="M3 3l18 18" />}
  </Icon>
);

const ScreenIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="13" rx="2" />
    <path d="M8 21h8" />
    <path d="M12 17v4" />
    <path d="M12 8v5" />
    <path d="M9.5 10.5L12 8l2.5 2.5" />
  </Icon>
);

const CaptionsIcon = () => (
  <Icon>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M7 10h2" />
    <path d="M7 14h2" />
    <path d="M13 10h4" />
    <path d="M13 14h3" />
  </Icon>
);

const HandIcon = () => (
  <Icon>
    <path d="M7 11V6a1.5 1.5 0 0 1 3 0v4" />
    <path d="M10 10V4.8a1.5 1.5 0 0 1 3 0V10" />
    <path d="M13 10V6a1.5 1.5 0 0 1 3 0v6" />
    <path d="M16 12V9a1.5 1.5 0 0 1 3 0v5c0 4-2.5 6-6 6h-2c-2 0-3-1-4-2l-3-3a1.5 1.5 0 0 1 2.1-2.1L9 15" />
  </Icon>
);

const WhiteboardIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="14" rx="2" />
    <path d="M7 21h10" />
    <path d="M9 14l5-5" />
    <path d="M14 9l1.5 1.5" />
  </Icon>
);

const SmileIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 14s1.5 2 4 2 4-2 4-2" />
    <path d="M9 9h.01" />
    <path d="M15 9h.01" />
  </Icon>
);

const PeopleIcon = () => (
  <Icon>
    <path d="M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2" />
    <circle cx="9.5" cy="7" r="4" />
    <path d="M17 11a4 4 0 0 0 0-8" />
    <path d="M21 21v-2a4 4 0 0 0-3-3.87" />
  </Icon>
);

const ChatIcon = () => (
  <Icon>
    <path d="M21 11.5a8.38 8.38 0 0 1-9 8.5 9.3 9.3 0 0 1-4-.9L3 21l1.9-4.2A8.1 8.1 0 0 1 3 11.5 8.5 8.5 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5z" />
  </Icon>
);

const InfoIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 10v6" />
    <path d="M12 7h.01" />
  </Icon>
);

const MoreIcon = () => (
  <Icon>
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
  </Icon>
);

const PhoneIcon = () => (
  <Icon>
    <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.8 2.1z" />
  </Icon>
);

const PollIcon = () => (
  <Icon>
    <path d="M4 20V10" />
    <path d="M10 20V4" />
    <path d="M16 20v-7" />
    <path d="M22 20H2" />
  </Icon>
);

const HeadsetIcon = () => (
  <Icon>
    <path d="M3 14v-2a9 9 0 0 1 18 0v2" />
    <rect x="2" y="14" width="5" height="7" rx="2" />
    <rect x="17" y="14" width="5" height="7" rx="2" />
  </Icon>
);

const FileIcon = () => (
  <Icon>
    <path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
  </Icon>
);

const CopyIcon = () => (
  <Icon>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </Icon>
);

/* =========================================================
   PIN BUTTON, SHARED SCREEN TILE, WHITEBOARD THUMBNAIL (2026-12-13)
========================================================= */

const PinIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 17v5" />
    <path d="M9 10.76V6h6v4.76l2.38 2.38A1 1 0 0 1 16.67 15H7.33a1 1 0 0 1-.71-1.71z" />
    <path d="M8 3h8" />
  </svg>
);

/** Pin menu on a tile: Pin for me / Unpin; the host also gets Pin for everyone / Unpin for everyone. */
function PinButton({ pinKey, label }) {
  const ctx = React.useContext(PinContext);
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  if (!ctx || !pinKey) return null;
  const { pins, isHost, pinnedKey } = ctx;
  const onScreen = pinnedKey === pinKey;
  const mineHere = pins.mine === pinKey;
  const allHere = pins.all === pinKey;

  const choose = (fn) => {
    fn();
    setOpen(false);
  };

  return (
    <div className={`tct-pin ${onScreen ? "tct-pin-on" : ""}`} ref={boxRef}>
      <button
        type="button"
        className="tct-pin-button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={onScreen ? `${label} is pinned` : `Pin ${label}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <PinIcon />
      </button>
      {open && (
        <div className="tct-pin-menu" role="menu">
          {onScreen ? (
            <button type="button" role="menuitem" onClick={() => choose(() => pins.pinForMe(allHere && !mineHere ? NO_PIN : null))}>
              Unpin for me
            </button>
          ) : (
            <button type="button" role="menuitem" onClick={() => choose(() => pins.pinForMe(pinKey))}>
              Pin for me
            </button>
          )}
          {isHost &&
            (allHere ? (
              <button type="button" role="menuitem" onClick={() => choose(() => pins.pinForAll(null))}>
                Unpin for everyone
              </button>
            ) : (
              <button type="button" role="menuitem" onClick={() => choose(() => pins.pinForAll(pinKey))}>
                Pin for everyone
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

/** One shared screen (on the stage, or small in the side strip). */
function ScreenTile({ trackRef, small = false }) {
  const participant = trackRef.participant;
  const name = `${displayName(participant)}${participant.isLocal ? " (You)" : ""}`;
  return (
    <div className={`tct-screen-tile ${small ? "tct-participant-tile tct-screen-tile-small" : ""}`}>
      <VideoTrack trackRef={trackRef} className="tct-shared-screen-video" disablePictureInPicture />
      <div className="tct-screen-label">{name} is presenting</div>
      <PinButton pinKey={screenKey(participant.identity)} label={`${displayName(participant)}'s screen`} />
    </div>
  );
}

/** The whiteboard while something else is pinned: a small tile in the side strip (pin it to see it big). */
function BoardThumb() {
  return (
    <div className="tct-participant-tile tct-board-thumb">
      <div className="tct-board-thumb-body">
        <WhiteboardIcon />
        <span>Whiteboard</span>
      </div>
      <PinButton pinKey={BOARD_KEY} label="the whiteboard" />
    </div>
  );
}

/* =========================================================
   PARTICIPANT TILE
========================================================= */

  function ParticipantTile({
  participant,
  large = false,
  isLocal = false,
  handRaised = false,
  style = undefined, // rectangle gallery: width / height of the tile
}) {

const room = useRoomContext();

useEffect(() => {
  const handler = (payload, sender) => {
    try {
      const data = JSON.parse(
        new TextDecoder().decode(payload)
      );

      if (
        data.type === "hand" &&
        sender?.identity === participant.identity
      ) {
        setHandRaised(Boolean(data.raised));
      }
    } catch {
      // Ignore unrelated messages
    }
  };

  room.on(RoomEvent.DataReceived, handler);

  return () => {
    room.off(RoomEvent.DataReceived, handler);
  };
}, [room, participant.identity]);


  const videoTracks = useTracks(
  [
    {
      source: Track.Source.Camera,
      withPlaceholder: true,
    },
    {
      source: Track.Source.ScreenShare,
      withPlaceholder: false,
    },
  ],
  {
    onlySubscribed: false,
  }
);

  const videoTrack = videoTracks.find(
  (track) =>
    track.participant.identity === participant.identity &&
    track.source === Track.Source.Camera
);

const screenTrack = videoTracks.find(
  (track) =>
    track.participant.identity === participant.identity &&
    track.source === Track.Source.ScreenShare
);

  const cameraEnabled =
    participant.isCameraEnabled ??
    participant.getTrackPublication?.(
      Track.Source.Camera
    )?.isSubscribed;

  const name = displayName(participant);
const isSpeaking = participant.isSpeaking;
  // weak internet of this person; their video paused by MY data saver
  const { quality } = useConnectionQualityIndicator({ participant });
  const videoPaused = !isLocal && Boolean(videoTrack?.publication) && cameraEnabled && !videoTrack.publication.isSubscribed;

return (
  <div
    className={`tct-participant-tile ${
      large ? "tct-participant-large" : ""
    } ${isSpeaking ? "tct-participant-speaking" : ""}`}
    style={style}
  >
      <PinButton pinKey={camKey(participant.identity)} label={isLocal ? "yourself" : name} />
      <div className="tct-video-layer">
        {cameraEnabled && videoTrack?.publication && !videoPaused ? (
          <VideoTrack
            trackRef={videoTrack}
            className="tct-video"
            disablePictureInPicture
          />
        ) : (
          <div className="tct-avatar-stage">
            <div className="tct-avatar">
              {initials(name)}
            </div>
            {videoPaused && <div className="tct-video-paused">Video paused to save data</div>}
          </div>
        )}
      </div>
      {isBad(quality) && (
        <div className="tct-weak-chip" title="This person's internet is weak">
          <SignalBars quality={quality} /> Weak internet
        </div>
      )}
        {handRaised && (
  <div
    style={{
      position: "absolute",
      top: 12,
      right: 12,
      zIndex: 5,
      background: "#ffffff",
      borderRadius: "50%",
      padding: 8,
      fontSize: 22,
      boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
    }}
    title="Hand raised"
  >
    ✋
  </div>
)}

      <div className="tct-participant-name">
        {name}
        {isLocal && " (You)"}
      </div>

      {!cameraEnabled && (
        <div className="tct-camera-off-badge">
          <CameraIcon off />
        </div>
      )}

      {!participant.isMicrophoneEnabled && (
        <div className="tct-mic-off-badge">
          <MicIcon off />
        </div>
      )}
    </div>
  );
}

/* =========================================================
   PARTICIPANTS GRID
========================================================= */

// mode "gallery": the main area (rectangle gallery). mode "sidebar": the strip next to a shared screen / pin, where
// hiddenIdentity (the pinned camera, already big on the stage) is left out and extraTiles (small screens) come first.
function ParticipantsGrid({ raisedHands, mode = "gallery", hiddenIdentity = null, extraTiles = null }) {
  const everyone = useParticipants();
  const participants = useMemo(
    () => (hiddenIdentity ? everyone.filter((p) => p.identity !== hiddenIdentity) : everyone),
    [everyone, hiddenIdentity]
  );
  const room = useRoomContext();

  const [currentPage, setCurrentPage] = useState(0);
  const [activeSpeakerIds, setActiveSpeakerIds] = useState(
    () => (room.activeSpeakers || []).map((p) => p.identity)
  );

  // Track active speakers through LiveKit.
  useEffect(() => {
    const handleActiveSpeakers = (speakers) => {
      setActiveSpeakerIds(
        speakers.map((participant) => participant.identity)
      );
    };

    room.on(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakers);

    return () => {
      room.off(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakers);
    };
  }, [room]);

  // Sort active speakers first, then local participant,
  // followed by other participants alphabetically.
  const sortedParticipants = useMemo(() => {
    const speakerOrder = new Map(
      activeSpeakerIds.map((id, index) => [id, index])
    );

    return [...participants].sort((a, b) => {
      const aSpeaking = speakerOrder.has(a.identity);
      const bSpeaking = speakerOrder.has(b.identity);

      if (aSpeaking && !bSpeaking) return -1;
      if (!aSpeaking && bSpeaking) return 1;

      if (aSpeaking && bSpeaking) {
        return speakerOrder.get(a.identity) -
          speakerOrder.get(b.identity);
      }

      if (a.isLocal && !b.isLocal) return -1;
      if (!a.isLocal && b.isLocal) return 1;

      return displayName(a).localeCompare(displayName(b));
    });
  }, [participants, activeSpeakerIds]);

  // Maximum visible participants per screen: 12 on computers, 6 on phones (2026-12-14, was 6 everywhere).
  const [isSmallScreen, setIsSmallScreen] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.("(max-width: 700px)").matches
  );
  useEffect(() => {
    const query = window.matchMedia?.("(max-width: 700px)");
    if (!query) return undefined;
    const onChange = () => setIsSmallScreen(query.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  const PARTICIPANTS_PER_PAGE = isSmallScreen ? 6 : 12;

  const totalPages = Math.ceil(
    sortedParticipants.length / PARTICIPANTS_PER_PAGE
  );

  // Keep current page valid when users join or leave.
  useEffect(() => {
    setCurrentPage((page) =>
      Math.min(page, Math.max(0, totalPages - 1))
    );
  }, [totalPages]);

  // Rectangle gallery (2026-12-13): measure the free area, then size equal tiles to fit it (stage.js galleryLayout).
  const [gridEl, setGridEl] = useState(null);
  const [box, setBox] = useState(null);
  useEffect(() => {
    if (!gridEl || mode !== "gallery" || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => {
      const cs = window.getComputedStyle(gridEl);
      const padX = parseFloat(cs.paddingLeft || 0) + parseFloat(cs.paddingRight || 0);
      const padY = parseFloat(cs.paddingTop || 0) + parseFloat(cs.paddingBottom || 0);
      const gap = parseFloat(cs.columnGap) || 8;
      const w = Math.max(0, gridEl.clientWidth - padX);
      const h = Math.max(0, gridEl.clientHeight - padY);
      setBox((old) => (old && old.w === w && old.h === h && old.gap === gap ? old : { w, h, gap }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(gridEl);
    return () => observer.disconnect();
  }, [gridEl, mode]);

  if (!sortedParticipants.length) {
    // side strip with only shared screens / the whiteboard in it
    if (mode === "sidebar") {
      return extraTiles ? (
        <div className="tct-participants-grid-wrap">
          <div className="tct-participants-grid">{extraTiles}</div>
        </div>
      ) : null;
    }
    return (
      <div className="tct-empty-room">
        <div className="tct-empty-avatar">T</div>
        <h2>Waiting for participants</h2>
        <p>Share the meeting link to invite others.</p>
      </div>
    );
  }

  const startIndex = currentPage * PARTICIPANTS_PER_PAGE;

  const visibleParticipants = sortedParticipants.slice(
    startIndex,
    startIndex + PARTICIPANTS_PER_PAGE
  );

  const gallery =
    mode === "gallery" && box ? galleryLayout(visibleParticipants.length, box.w, box.h, box.gap) : null;
  const tileSize = gallery && gallery.width > 0 ? { width: gallery.width, height: gallery.height } : undefined;

  return (
    <div className="tct-participants-grid-wrap">

      <div
        ref={setGridEl}
        className={`tct-participants-grid count-${visibleParticipants.length}${tileSize ? " tct-gallery" : ""}`}
      >
        {mode === "sidebar" && extraTiles}
        {visibleParticipants.map((participant) => (
          <ParticipantTile
            key={participant.identity}
            participant={participant}
            large={mode === "gallery" && sortedParticipants.length === 1}
            isLocal={participant.isLocal}
            handRaised={Boolean(
              raisedHands?.[participant.identity]
            )}
            style={tileSize}
          />
        ))}
      </div>

      {totalPages > 1 && (
        <div className="tct-grid-pagination">

          <button
            type="button"
            className="tct-grid-page-button"
            onClick={() =>
              setCurrentPage((page) => Math.max(0, page - 1))
            }
            disabled={currentPage === 0}
          >
            &#8592; Previous
          </button>

          <span className="tct-grid-page-info">
            Screen {currentPage + 1} of {totalPages}
            {" "}·{" "}
            {sortedParticipants.length} participants
          </span>

          <button
            type="button"
            className="tct-grid-page-button"
            onClick={() =>
              setCurrentPage((page) =>
                Math.min(totalPages - 1, page + 1)
              )
            }
            disabled={currentPage >= totalPages - 1}
          >
            Next &#8594;
          </button>

        </div>
      )}

    </div>
  );
}


/* =========================================================
   CONTROL BUTTON
========================================================= */

function ControlButton({
  children,
  label,
  active = false,
  danger = false,
  onClick,
  disabled = false,
}) {
  return (
    <button
      type="button"
      className={`tct-control-button ${
        active ? "active" : ""
      } ${danger ? "danger" : ""}`}
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
    >
      <span className="tct-control-icon">
        {children}
      </span>
      <span className="tct-control-label">
        {label}
      </span>
    </button>
  );
}

/* =========================================================
   CHAT PANEL
========================================================= */


function ChatPanel({ onClose, isOpen, onUnreadChange, onIncoming, meetingId, canSave = true }) {
  const room = useRoomContext();
  // 2026-12-14: popup for a new message while the chat is closed (kept in a ref so the listener is not re-attached).
  const onIncomingRef = useRef(onIncoming);
  onIncomingRef.current = onIncoming;

  const [messages, setMessages] = useState([]);
  const [message, setMessage] = useState("");
  const [sendError, setSendError] = useState("");

  const isOpenRef = useRef(isOpen);

  useEffect(() => {
    isOpenRef.current = isOpen;

    if (isOpen) {
      onUnreadChange(0);
    }
  }, [isOpen, onUnreadChange]);

  useEffect(() => {
    const handler = (payload, participant, _kind, topic) => {
      try {
        if (!payload) return;
        // Chat messages have no topic. Messages with one are something else: TCT LMS class notices ("tct-notice"),
        // the shared whiteboard ("tct-wb"), tutor-control notices ("tct-moderation").
        if (topic) return;

        if (
          participant?.identity &&
          participant.identity === room.localParticipant.identity
        ) {
          return;
        }

        const text = new TextDecoder().decode(payload);
        if (!text.trim()) return;

        // Raise hand and reactions travel on the same channel as JSON ({"type":"hand"|"reaction",...}); they have their
        // own handlers and must not appear in the chat as raw text (fixed 2026-12-12).
        if (text.trimStart().startsWith("{")) {
          try {
            const data = JSON.parse(text);
            if (data && (data.type === "hand" || data.type === "reaction")) return;
          } catch {
            // not JSON: a normal chat message that starts with "{"
          }
        }

        setMessages((current) => [
          ...current,
          {
            id: `${Date.now()}-${Math.random()}`,
            text,
            name:
              participant?.name ||
              participant?.identity ||
              "Participant",
            local: false,
          },
        ]);

        if (!isOpenRef.current) {
          onUnreadChange((count) => count + 1);
          onIncomingRef.current?.({
            name: participant?.name || participant?.identity || "Participant",
            text,
          });

          // 2026-12-14: clearer two-tone "ding-dong" (the old single short beep was easy to miss).
          try {
            const AudioContextClass =
              window.AudioContext || window.webkitAudioContext;

            if (AudioContextClass) {
              const audio = new AudioContextClass();
              const gain = audio.createGain();
              gain.gain.value = 0.18;
              gain.connect(audio.destination);

              [[880, 0], [660, 0.18]].forEach(([frequency, delay], index) => {
                const oscillator = audio.createOscillator();
                oscillator.type = "sine";
                oscillator.frequency.value = frequency;
                oscillator.connect(gain);
                if (index === 1) {
                  oscillator.onended = () => {
                    audio.close().catch(() => {});
                  };
                }
                oscillator.start(audio.currentTime + delay);
                oscillator.stop(audio.currentTime + delay + 0.16);
              });
            }
          } catch (error) {
            console.warn("Chat sound unavailable:", error);
          }
        }
      } catch (error) {
        console.error("Failed to receive chat message:", error);
      }
    };

    room.on(RoomEvent.DataReceived, handler);

    return () => {
      room.off(RoomEvent.DataReceived, handler);
    };
  }, [room, onUnreadChange]);

  // Earlier messages of this class (saved on the server since 2026-12-12): shown when joining late or after a refresh.
  useEffect(() => {
    if (!meetingId) return undefined;
    let active = true;
    api(`/meetings/${meetingId}/chat`)
      .then((list) => {
        if (!active || !Array.isArray(list) || !list.length) return;
        const me = room.localParticipant?.identity;
        const earlier = list.map((m) => ({ id: m.id, text: m.text, name: m.name, local: m.userId === me }));
        setMessages((current) => {
          // a message that arrived live while loading is also in the saved list: keep it once
          const seen = new Set(earlier.map((m) => `${m.name}|${m.text}`));
          return [...earlier, ...current.filter((m) => !seen.has(`${m.name}|${m.text}`))];
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId]);

  async function sendMessage() {
    const text = message.trim();

    if (!text || !room.localParticipant) return;

    setSendError("");
    // keep a copy for the class summary / late joiners (the live message below does not wait for it)
    if (meetingId && canSave) {
      api(`/meetings/${meetingId}/chat`, { method: "POST", body: JSON.stringify({ text }) }).catch(() => {});
    }

    try {
      await room.localParticipant.publishData(
        new TextEncoder().encode(text),
        { reliable: true }
      );

      setMessages((current) => [
        ...current,
        {
          id: `${Date.now()}-${Math.random()}`,
          text,
          name:
            room.localParticipant.name ||
            room.localParticipant.identity ||
            "You",
          local: true,
        },
      ]);

      setMessage("");
    } catch (error) {
      console.error("Failed to send chat message:", error);
      setSendError("Message failed to send. Please try again.");
    }
  }

  return (
    <aside
      className="tct-side-panel"
      style={{ display: isOpen ? undefined : "none" }}
    >
      <div className="tct-side-header">
        <div>
          <strong>Chat</strong>
          <span>Meeting messages</span>
        </div>

        <button
          className="tct-close-button"
          onClick={onClose}
          aria-label="Close chat"
        >
          ×
        </button>
      </div>

      <div className="tct-chat-messages">
        {!messages.length ? (
          <div className="tct-chat-empty">
            <div className="tct-chat-empty-icon">
              <ChatIcon />
            </div>
            <strong>No messages yet</strong>
            <span>
              Messages sent here will be visible to everyone
              in the meeting.
            </span>
          </div>
        ) : (
          messages.map((item) => (
            <div
              key={item.id}
              className={`tct-chat-message ${
                item.local ? "local" : ""
              }`}
            >
              <div className="tct-chat-avatar">
                {initials(item.name)}
              </div>

              <div className="tct-chat-content">
                <strong>{item.name}</strong>
                <p>{item.text}</p>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="tct-chat-input-area">
        <input
          value={message}
          onChange={(e) => {
            setMessage(e.target.value);
            setSendError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
          placeholder="Send a message"
        />

        <button
          type="button"
          onClick={sendMessage}
          disabled={!message.trim()}
        >
          Send
        </button>

        {sendError && (
          <span className="tct-chat-error" role="alert">
            {sendError}
          </span>
        )}
      </div>
    </aside>
  );
}

/* =========================================================
   PEOPLE PANEL
========================================================= */

function PeoplePanel({ onClose, meetingId, isHost, locked, onLockedChange, onResult }) {
  const participants = useParticipants();
  const [requests, setRequests] = useState([]);
  const [requestError, setRequestError] = useState("");
  const [processingId, setProcessingId] = useState("");

  useEffect(() => {
    if (!isHost || !meetingId) return;

    let active = true;
    let loading = false;

    async function loadRequests() {
      if (loading) return;
      loading = true;

      try {
        const data = await api(`/meetings/${meetingId}/requests`);

        if (active) {
          setRequests(Array.isArray(data) ? data : []);
          setRequestError("");
        }
      } catch (e) {
        if (active) setRequestError(e.message);
      } finally {
        loading = false;
      }
    }

    loadRequests();
    const timer = window.setInterval(loadRequests, 2000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [meetingId, isHost]);

  async function respondToRequest(requestId, status) {
    setProcessingId(requestId);
    setRequestError("");

    try {
      await api(
        `/meetings/${meetingId}/requests/${requestId}`,
        {
          method: "POST",
          body: JSON.stringify({ status })
        }
      );

      setRequests((current) =>
        current.filter((request) => request.id !== requestId)
      );
    } catch (e) {
      setRequestError(e.message || "Unable to process request.");
    } finally {
      setProcessingId("");
    }
  }

  return (
    <aside className="tct-side-panel">
      <div className="tct-side-header">
        <div>
          <strong>People</strong>
          <span>
            {participants.length} participant
            {participants.length !== 1 ? "s" : ""}
          </span>
        </div>

        <button className="tct-close-button" onClick={onClose}>
          ×
        </button>
      </div>

      <div className="tct-people-list">
        {isHost && (
          <HostPanelTools meetingId={meetingId} locked={locked} onLockedChange={onLockedChange} onResult={onResult} />
        )}

        {isHost && (
          <section style={{ padding: "12px", borderBottom: "1px solid #e5e7eb" }}>
            <strong>Waiting to join ({requests.length})</strong>

            {requestError && (
              <p role="alert" style={{ color: "#b91c1c", fontSize: "12px" }}>
                {requestError}
              </p>
            )}

            {requests.length === 0 && !requestError && (
              <p style={{ color: "#8793a3", fontSize: "13px" }}>
                No pending requests
              </p>
            )}

            {requests.map((request) => (
              <div
                key={`${request.type}-${request.id}`}
                style={{
                  padding: "10px 0",
                  borderBottom: "1px solid #f0f0f0"
                }}
              >
                <strong>{request.name}</strong>
                <div style={{ fontSize: "12px", color: "#8793a3" }}>
                  {request.type === "GUEST" ? "Guest" : "Registered user"}
                </div>

                <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
                  <button
                    className="primary"
                    disabled={processingId === request.id}
                    onClick={() => respondToRequest(request.id, "APPROVED")}
                  >
                    Approve
                  </button>

                  <button
                    className="secondary"
                    disabled={processingId === request.id}
                    onClick={() => respondToRequest(request.id, "REJECTED")}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {participants.map((participant) => {
          const name = displayName(participant);

          return (
            <div className="tct-person-row" key={participant.identity}>
              <div className="tct-person-avatar">{initials(name)}</div>

              <div className="tct-person-info">
                <strong>
                  {name}
                  {participant.isLocal && " (You)"}
                </strong>
                <span>
                  {participant.isMicrophoneEnabled
                    ? "Microphone on"
                    : "Microphone off"}
                </span>
              </div>

              <div className="tct-person-status">
                <MicIcon off={!participant.isMicrophoneEnabled} />
              </div>

              {isHost && !participant.isLocal && (
                <HostRowActions meetingId={meetingId} participant={participant} onResult={onResult} />
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

/* =========================================================
   TOP BAR
========================================================= */


function NetworkStatus({ net }) {
  const [open, setOpen] = useState(false);
  const choiceText = { auto: "Automatic", on: "Always on", off: "Off" };
  return (
    <div className="tct-net">
      <button
        type="button"
        className={`tct-net-button ${isBad(net.quality) ? "bad" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title="Your connection"
        aria-label={`Your connection: ${qualityLabel(net.quality)}`}
      >
        <SignalBars quality={net.quality} />
        <span className="tct-net-text">{qualityLabel(net.quality)}</span>
        {net.saver && <span className="tct-net-saver">Data saver</span>}
      </button>
      {open && (
        <div className="tct-net-menu" role="menu">
          <strong>Your internet: {qualityLabel(net.quality)}</strong>
          <p>
            Data saver pauses other people's video so that the sound, the shared screen and the whiteboard keep working on a
            weak connection.
          </p>
          {["auto", "on", "off"].map((value) => (
            <label key={value} className="tct-net-choice">
              <input type="radio" name="tct-data-saver" checked={net.choice === value} onChange={() => net.setChoice(value)} />
              {choiceText[value]}
              {value === "auto" && " (when the internet is weak)"}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function MeetingTopBar({
  meetingName,
  participantCount,
  onMeetingDetails,
  net,
  recording = false,
}) {
  return (
    <header className="tct-meeting-topbar">
      <div className="tct-meeting-brand">
        <div className="tct-logo">
          <span>TCT</span> Meet
        </div>

        <div className="tct-top-divider" />

        <div className="tct-meeting-title">
          <strong>{meetingName || "TCT Meet"}</strong>
          <span>
            {participantCount} participant
            {participantCount !== 1 ? "s" : ""}
          </span>
        </div>
      </div>

      {recording && <RecordingSign />}
      {net && <NetworkStatus net={net} />}

      <button
        type="button"
        className="tct-meeting-details-button"
        onClick={onMeetingDetails}
        title="Meeting details"
        aria-label="Meeting details"
      >
        <InfoIcon />
      </button>
    </header>
  );
}


/* =========================================================
   MAIN MEETING CONTROLS
========================================================= */

function MeetingControls({
  onLeave,
  onWhiteboard,
  whiteboardOpen = false,
  onReactions,
  onLocalReaction,
  onHandRaise,
  onChat,
  unreadChat = 0,
  onPeople,
  onFiles,
  unreadFiles = 0,
  onPolls,
  onStaff,
  unreadStaff = 0,
  recordControl = null,
  captions,
  setCaptions,
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();

  const [handRaised, setHandRaised] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [openDeviceMenu, setOpenDeviceMenu] = useState(null);
  const [audioInputs, setAudioInputs] = useState([]);
  const [videoInputs, setVideoInputs] = useState([]);
  const [activeAudioDevice, setActiveAudioDevice] = useState("");
  const [activeVideoDevice, setActiveVideoDevice] = useState("");
  // Camera background (2026-12-12): blue-grey by default on computers; None / Blur / plain colours; remembered.
  const backgroundsAvailable = useMemo(() => !isPhoneOrTablet() && supportsBackgroundProcessors(), []);
  const [background, setBackground] = useState(() => (backgroundsAvailable ? savedBackground() : "none"));
  const [appliedBackground, setAppliedBackground] = useState("none");
  const [blurBusy, setBlurBusy] = useState(false);
  const blurProcessorRef = useRef(null);
  const cameraTrackRef = useRef(null);

  useEffect(() => {
    let mounted = true;

    async function refreshDevices() {
      try {
        // Device labels are normally available after permission is granted.
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (!mounted) return;
        setAudioInputs(devices.filter((device) => device.kind === "audioinput"));
        setVideoInputs(devices.filter((device) => device.kind === "videoinput"));
      } catch (error) {
        console.error("Could not list media devices:", error);
      }
    }

    refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);
    return () => {
      mounted = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
    };
  }, []);

  async function selectDevice(kind, deviceId) {
    try {
      await room.switchActiveDevice(kind, deviceId);
      if (kind === "audioinput") setActiveAudioDevice(deviceId);
      if (kind === "videoinput") setActiveVideoDevice(deviceId);
      setOpenDeviceMenu(null);
    } catch (error) {
      console.error(`Could not switch ${kind} device:`, error);
      window.alert("Could not switch this device. Check browser permissions and try again.");
    }
  }
  

  async function toggleMicrophone() {
    await localParticipant.setMicrophoneEnabled(
      !localParticipant.isMicrophoneEnabled
    );
  }

  

async function toggleCamera() {
  const cameraTrack = localParticipant
    .getTrackPublication(Track.Source.Camera)?.track;

  try {
    if (cameraTrack) {
      if (cameraTrack.isMuted) {
        await cameraTrack.unmute();
      } else {
        await cameraTrack.mute();
      }
    } else {
      await localParticipant.setCameraEnabled(true);
    }
  } catch (error) {
    console.error("Camera toggle error:", error);
  }
}

// Puts the chosen background on the camera (LiveKit background processor, the same one blur used before).
async function applyBackground(id) {
  const cameraTrack = localParticipant.getTrackPublication(Track.Source.Camera)?.track;
  if (!cameraTrack) return false;
  setBlurBusy(true);
  try {
    let processor = blurProcessorRef.current;
    // a new camera track (camera switched off and on again, other camera chosen) needs the processor again
    if (!processor || cameraTrackRef.current !== cameraTrack) {
      if (id === "none") {
        setAppliedBackground("none");
        return true;
      }
      // MediaPipe's basic selfie model (the library default). Tried 2026-12-12: the detailed "multiclass" model does not
      // work with this library (its output is read the other way round – nothing gets replaced).
      processor = BackgroundProcessor({ mode: "disabled" });
      await cameraTrack.setProcessor(processor);
      blurProcessorRef.current = processor;
      cameraTrackRef.current = cameraTrack;
    }
    await processor.switchTo(processorOptions(id));
    setAppliedBackground(id);
    return true;
  } catch (error) {
    console.error("Background error:", error);
    setAppliedBackground("none");
    return false;
  } finally {
    setBlurBusy(false);
  }
}

async function chooseBackground(id) {
  if (blurBusy) return;
  setBackground(id);
  saveBackground(id);
  if (!localParticipant.isCameraEnabled) return; // used when the camera is turned on
  const ok = await applyBackground(id);
  if (!ok) window.alert("This background could not be used on this computer. Your camera stays without a background.");
}

// Whenever the camera is on, keep the chosen background on it (first start, camera off/on, other camera).
const cameraOn = localParticipant.isCameraEnabled;
const cameraTrackNow = localParticipant.getTrackPublication(Track.Source.Camera)?.track || null;
useEffect(() => {
  if (!backgroundsAvailable || !cameraOn || !cameraTrackNow) return;
  if (cameraTrackRef.current === cameraTrackNow && appliedBackground === background) return;
  if (background === "none" && cameraTrackRef.current !== cameraTrackNow) return;
  applyBackground(background);
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [backgroundsAvailable, cameraOn, cameraTrackNow, background]);

  async function toggleScreenShare() {
  try {
    await localParticipant.setScreenShareEnabled(
      !localParticipant.isScreenShareEnabled
    );
  } catch (error) {
    console.error("Screen sharing error:", error);
  }
}

  
async function toggleHand() {
  const next = !handRaised;

  const name =
    localParticipant.name ||
    localParticipant.identity ||
    "A participant";

  setHandRaised(next);
  onHandRaise?.(next, name);

  try {
    await room.localParticipant.publishData(
      new TextEncoder().encode(
        JSON.stringify({
          type: "hand",
          raised: next,
          name,
          identity: localParticipant.identity,
        })
      ),
      { reliable: true }
    );
  } catch (error) {
    setHandRaised(!next);
    console.error("Hand raise error:", error);
  }
}


  return (
    <div className="tct-bottom-bar">
      <div className="tct-meeting-time">
        <span className="tct-live-dot" />
        <span>Live</span>
      </div>

      <div className="tct-controls-center">
        <div className="tct-device-control">
          <ControlButton
            label={
              localParticipant.isMicrophoneEnabled
                ? "Mute microphone"
                : "Unmute microphone"
            }
            active={!localParticipant.isMicrophoneEnabled}
            onClick={toggleMicrophone}
          >
            <MicIcon off={!localParticipant.isMicrophoneEnabled} />
          </ControlButton>
          <button
            type="button"
            className={`tct-device-chevron ${openDeviceMenu === "audio" ? "open" : ""}`}
            onClick={() => setOpenDeviceMenu((current) => current === "audio" ? null : "audio")}
            aria-label="Microphone options"
            title="Microphone options"
          ><ChevronDownIcon /></button>
          {openDeviceMenu === "audio" && (
            <div className="tct-device-menu">
              <div className="tct-device-menu-title">Microphone</div>
              {audioInputs.length ? audioInputs.map((device, index) => (
                <button type="button" key={device.deviceId || `audio-${index}`} className="tct-device-option"
                  onClick={() => selectDevice("audioinput", device.deviceId)}>
                  <span className="tct-device-option-name">{device.label || `Microphone ${index + 1}`}</span>
                  {(activeAudioDevice ? activeAudioDevice === device.deviceId : index === 0) && <span className="tct-device-check">✓</span>}
                </button>
              )) : <div className="tct-device-empty">No microphones detected</div>}
            </div>
          )}
        </div>

        <div className="tct-device-control">
          <ControlButton
            label={localParticipant.isCameraEnabled ? "Turn off camera" : "Turn on camera"}
            active={!localParticipant.isCameraEnabled}
            onClick={toggleCamera}
          >
            <CameraIcon off={!localParticipant.isCameraEnabled} />
          </ControlButton>
          <button
            type="button"
            className={`tct-device-chevron ${openDeviceMenu === "video" ? "open" : ""}`}
            onClick={() => setOpenDeviceMenu((current) => current === "video" ? null : "video")}
            aria-label="Camera options"
            title="Camera options"
          ><ChevronDownIcon /></button>
          {openDeviceMenu === "video" && (
            <div className="tct-device-menu tct-camera-device-menu">
              <div className="tct-device-menu-title">Camera</div>
              {videoInputs.length ? videoInputs.map((device, index) => (
                <button type="button" key={device.deviceId || `video-${index}`} className="tct-device-option"
                  onClick={() => selectDevice("videoinput", device.deviceId)}>
                  <span className="tct-device-option-name">{device.label || `Camera ${index + 1}`}</span>
                  {(activeVideoDevice ? activeVideoDevice === device.deviceId : index === 0) && <span className="tct-device-check">✓</span>}
                </button>
              )) : <div className="tct-device-empty">No cameras detected</div>}
              <div className="tct-device-menu-divider" />
              <div className="tct-device-menu-title">
                Background {blurBusy && <span className="tct-bg-busy">applying…</span>}
              </div>
              {backgroundsAvailable ? (
                <div className="tct-bg-grid" role="radiogroup" aria-label="Camera background">
                  {BACKGROUNDS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      role="radio"
                      aria-checked={background === b.id}
                      className={`tct-bg-option ${background === b.id ? "active" : ""}`}
                      disabled={blurBusy}
                      onClick={() => chooseBackground(b.id)}
                      title={b.id === DEFAULT_BACKGROUND ? `${b.label} (default)` : b.label}
                    >
                      <span
                        className={`tct-bg-swatch tct-bg-${b.id}`}
                        style={b.colors ? { background: `linear-gradient(${b.colors[0]}, ${b.colors[1]})` } : undefined}
                      >
                        {b.id === "none" && "∅"}
                        {b.id === "blur" && "◌"}
                      </span>
                      <span className="tct-bg-label">{b.label}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="tct-device-empty">Backgrounds are available on a computer (Chrome, Edge, Firefox or Safari).</div>
              )}
              {backgroundsAvailable && !["blur", "none"].includes(background) && (
                <div className="tct-bg-tip">
                  Showing a book, paper or pen? Use <b>Blur</b> or <b>None</b> – a colour background can hide things you hold up,
                  and thin things like glasses frames.
                </div>
              )}
            </div>
          )}
        </div>


        <ControlButton
          label="Raise hand"
          active={handRaised}
          onClick={toggleHand}
        >
          <HandIcon />
        </ControlButton>

        {CAN_SHARE_SCREEN && (
        <ControlButton
          label="Share screen"
          active={localParticipant.isScreenShareEnabled}
          onClick={toggleScreenShare}
        >
          <ScreenIcon />
        </ControlButton>
        )}

        <ControlButton
          label="Whiteboard"
          active={whiteboardOpen}
          onClick={onWhiteboard}
        >
          <WhiteboardIcon />
        </ControlButton>

        
        <ControlButton
          label="Reactions"
          onClick={() => setShowEmojiPicker((open) => !open)}
        >
          <SmileIcon />
          </ControlButton>

        

{showEmojiPicker && (
  <div
    style={{
      position: "fixed",
      bottom: "100px",
      left: "50%",
      transform: "translateX(-50%)",
      display: "grid",
      gridTemplateColumns: "repeat(6, 1fr)",
      gap: "8px",
      padding: "12px",
      background: "#ffffff",
      border: "1px solid #d1d5db",
      borderRadius: "12px",
      boxShadow: "0 8px 24px rgba(0,0,0,0.2)",
      zIndex: 1000,
    }}
  >
    {[
      "😀", "😂", "🤣", "😊", "😍", "🥰",
      "😎", "🤔", "😮", "😢", "😭", "😡",
      "👍", "👎", "👏", "🙌", "❤️", "💔",
      "🎉", "🔥", "💯", "🙏", "✅", "👋",
    ].map((emoji) => (
      <button
        key={emoji}
        type="button"
        onClick={async () => {
          // Show the reaction immediately to the sender.
          onLocalReaction?.(emoji);

          // Send the reaction to everyone else in the meeting.
          try {
            await room.localParticipant.publishData(
              new TextEncoder().encode(
                JSON.stringify({ type: "reaction", emoji })
              ),
              { reliable: true }
            );
          } catch (error) {
            console.error("Reaction send error:", error);
          }

          setShowEmojiPicker(false);
        }}
        style={{
          fontSize: "26px",
          border: "none",
          background: "transparent",
          cursor: "pointer",
          padding: "5px",
        }}
        title={`Send ${emoji}`}
      >
        {emoji}
      </button>
    ))}
  </div>
)}



      

        {recordControl}

        <button
          type="button"
          className="tct-leave-button"
          onClick={onLeave}
          title="Leave meeting"
          aria-label="Leave meeting"
        >
          <PhoneIcon />
        </button>
      </div>

      <div className="tct-controls-right">
        <button
          type="button"
          className="tct-mini-control"
          onClick={onPeople}
          title="People"
        >
          <PeopleIcon />
        </button>

        <button
          type="button"
          className="tct-mini-control tct-has-badge"
          onClick={onChat}
          title="Chat"
          aria-label={unreadChat > 0 ? `Chat, ${unreadChat} new` : "Chat"}
        >
          <ChatIcon />
          {unreadChat > 0 && <span className="tct-badge">{unreadChat > 99 ? "99+" : unreadChat}</span>}
        </button>

        {onPolls && (
          <button type="button" className="tct-mini-control" onClick={onPolls} title="Questions & quizzes" aria-label="Questions & quizzes">
            <PollIcon />
          </button>
        )}

        {onStaff && (
          <button
            type="button"
            className="tct-mini-control tct-has-badge"
            onClick={onStaff}
            title="Message TCT staff"
            aria-label="Message TCT staff"
          >
            <HeadsetIcon />
            {unreadStaff > 0 && <span className="tct-badge">{unreadStaff}</span>}
          </button>
        )}

        <button
          type="button"
          className="tct-mini-control tct-has-badge"
          onClick={onFiles}
          title="Class files"
          aria-label="Class files"
        >
          <FileIcon />
          {unreadFiles > 0 && <span className="tct-badge">{unreadFiles}</span>}
        </button>
      </div>
    </div>
  );
}

/* =========================================================
   MEETING CONTENT
========================================================= */

export function MeetingContent({
  meetingName,
  meetingId,
  isHost,
  hostId,
  initialLocked = false,
  deviceNotice = "",
  isLms = false,
  recordingMode = "off",
  onLeave,
  onCopy,
}) {
  const participants = useParticipants();

  const screenShareTracks = useTracks(
  [
    {
      source: Track.Source.ScreenShare,
      withPlaceholder: false,
    },
  ],
  { onlySubscribed: false }
);

// 2026-12-13: every shared screen is shown (several people can share at the same time), not only the first one.
const activeScreenShares = screenShareTracks.filter(
  (track) => track.publication
);

  const [sidePanel, setSidePanel] = useState(null);
  const sidePanelLatest = useRef(null);
  sidePanelLatest.current = sidePanel;
  const [unreadChat, setUnreadChat] = useState(0);
  // 2026-12-14: popup { name, text } for the newest chat message while the chat is closed.
  const [chatPopup, setChatPopup] = useState(null);
  const chatPopupTimer = useRef(null);
  const showChatPopup = useCallback((msg) => {
    setChatPopup(msg);
    window.clearTimeout(chatPopupTimer.current);
    chatPopupTimer.current = window.setTimeout(() => setChatPopup(null), 6000);
  }, []);
  useEffect(() => () => window.clearTimeout(chatPopupTimer.current), []);
  // 2026-12-14: "(2) New messages – TCT Meet" in the browser tab while chat messages are unread.
  useEffect(() => {
    const unreadPrefix = /^\(\d+\) New messages? – /;
    const base = document.title.replace(unreadPrefix, "");
    document.title = unreadChat > 0 ? `(${unreadChat}) New message${unreadChat > 1 ? "s" : ""} – ${base}` : base;
    return () => {
      document.title = document.title.replace(unreadPrefix, "");
    };
  }, [unreadChat]);
  const room = useRoomContext();
  const [raisedHands, setRaisedHands] = useState({});
  const [toast, setToast] = useState("");
  // TCT LMS class notices (e.g. "Your tutor has not joined yet – Ops has been informed", "5 minutes left"), sent by the
  // TCT Meet server with the data topic "tct-notice". Shown as a banner until closed or replaced.
  const [classNotice, setClassNotice] = useState("");
  useEffect(() => {
    if (!room) return undefined;
    const onNotice = (payload, _participant, _kind, topic) => {
      if (topic !== "tct-notice" || !payload) return;
      try {
        const text = new TextDecoder().decode(payload).trim();
        if (text) setClassNotice(text);
      } catch {
        // ignore a broken notice
      }
    };
    room.on(RoomEvent.DataReceived, onNotice);
    return () => {
      room.off(RoomEvent.DataReceived, onNotice);
    };
  }, [room]);
  // Tutor controls: what the tutor did to me (muted, camera off, sharing stopped, removed) – shown as the same banner.
  useModerationNotices(room, setClassNotice);
  // camera / microphone could not start when joining (see MeetingRoom onError)
  useEffect(() => {
    if (deviceNotice) setClassNotice(deviceNotice);
  }, [deviceNotice]);
  const [locked, setLocked] = useState(Boolean(initialLocked));

  // Shared whiteboard (2026-12-12): the tutor opens it for everyone; students draw when the tutor allows.
  const board = useClassBoard({ room, meetingId, hostId, isHost });
  const [boardHidden, setBoardHidden] = useState(false);
  const [stageView, setStageView] = useState("board");
  useEffect(() => {
    if (board.state.open) setBoardHidden(false);
  }, [board.state.open]);
  const boardOpen = board.state.open && !boardHidden;
  const isObserver = room.localParticipant?.permissions?.canPublishData === false;

  // Pin for me / pin for everyone, and what the main area shows (stage.js).
  const pins = usePins(room, { hostId, isHost });
  const cameraIds = participants.map((p) => p.identity);
  const screenIds = activeScreenShares.map((t) => t.participant.identity);
  const pinned = effectivePin(pins, { cameras: cameraIds, screens: screenIds, boardOpen });
  const layout = stageLayout({ cameras: cameraIds, screens: screenIds, boardOpen, pin: pinned.key, stageView });
  const pinContext = useMemo(() => ({ pins, isHost, pinnedKey: pinned.key }), [pins, isHost, pinned.key]);
  const screenTrackOf = (identity) => activeScreenShares.find((t) => t.participant.identity === identity);
  const pinnedCamera = layout.stage[0]?.startsWith("cam:")
    ? participants.find((p) => p.identity === layout.stage[0].slice(4))
    : null;

  // Weak internet: indicator, warning, data saver (others' video paused).
  const net = useNetworkGuard(room);
  const [netWarnClosed, setNetWarnClosed] = useState(false);
  useEffect(() => {
    if (!net.warn) setNetWarnClosed(false);
  }, [net.warn]);
  const saverNoticeShown = useRef(false);
  useEffect(() => {
    if (net.saver && net.choice === "auto" && !saverNoticeShown.current) {
      saverNoticeShown.current = true;
      showToast("Weak internet: other people's video is paused to keep the sound clear");
    }
    if (!net.saver) saverNoticeShown.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [net.saver, net.choice]);

  // Recording (mode from the LMS Super Admin switch): red sign for everyone; Record button for the tutor in "tutor" mode.
  const recordingOn = useRecordingSign(room);
  const [recBusy, setRecBusy] = useState(false);
  async function toggleRecording() {
    if (recBusy) return;
    if (!recordingOn && !window.confirm("Start recording this class? Everyone in the class will see that it is being recorded.")) return;
    setRecBusy(true);
    try {
      await api(`/meetings/${meetingId}/recording/${recordingOn ? "stop" : "start"}`, { method: "POST", body: "{}" });
      showToast(recordingOn ? "Recording stopped – it will be in the class summary in the LMS" : "Recording starting…");
    } catch (e) {
      showToast(e.message || "Recording did not work");
    } finally {
      setRecBusy(false);
    }
  }

  // Replies from TCT staff (tutor only).
  const [unreadStaff, setUnreadStaff] = useState(0);
  const onStaffReply = React.useCallback((data) => {
    if (data?.t !== "reply") return;
    if (sidePanelLatest.current !== "staff") setUnreadStaff((n) => n + 1);
    setClassNotice(`${data.name || "TCT staff"}: ${data.text || ""}`);
  }, []);
  useServerTopic(room, STAFF_TOPIC, onStaffReply);

  // Class files: a new file shared by someone shows a badge and a short message.
  const [filesKey, setFilesKey] = useState(0);
  const [unreadFiles, setUnreadFiles] = useState(0);
  useEffect(() => {
    if (!room) return undefined;
    const decoder = new TextDecoder();
    const onFiles = (payload, participant, _kind, topic) => {
      if (topic !== FILES_TOPIC || participant || !payload) return;
      let data;
      try {
        data = JSON.parse(decoder.decode(payload));
      } catch {
        return;
      }
      setFilesKey((k) => k + 1);
      if (data?.t === "added" && sidePanelLatest.current !== "files") {
        setUnreadFiles((n) => n + 1);
        showToast(`${data.by || "Someone"} shared ${data.name || "a file"}`);
      }
    };
    room.on(RoomEvent.DataReceived, onFiles);
    return () => room.off(RoomEvent.DataReceived, onFiles);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room]);
  const canDraw = !isObserver && (isHost || board.state.draw);
  const [showMeetingReady, setShowMeetingReady] = useState(Boolean(isHost));
  const [reactions, setReactions] = useState([]);
  const [joinAlert, setJoinAlert] = useState(null);
  const [alertProcessing, setAlertProcessing] = useState(false);
  const [captions, setCaptions] = useState(false);
  const knownRequestIds = React.useRef(new Set());
  const requestsInitialized = React.useRef(false);

  function addLocalReaction(emoji) {
    const id = `${Date.now()}-${Math.random()}`;
    const name = "You"; // 2026-12-14: label under one's own reaction

    setReactions((current) => [...current, { id, emoji, name, ...scatterSpot() }]);

    window.setTimeout(() => {
      setReactions((current) =>
        current.filter((reaction) => reaction.id !== id)
      );
    }, 4000);
  }

useEffect(() => {
  const handleHandRaise = (payload, participant) => {
    if (!participant) return;

    try {
      const data = JSON.parse(
        new TextDecoder().decode(payload)
      );

      
if (data.type === "reaction") {
  // The sender displays their reaction locally; ignore a possible echo.
  if (participant?.identity === room.localParticipant.identity) return;

  const id = `${Date.now()}-${Math.random()}`;
  setReactions((current) => [
    ...current,
    {
      id,
      emoji: data.emoji,
      name: participant?.name || participant?.identity || "Participant",
      ...scatterSpot(),
    },
  ]);

  window.setTimeout(() => {
    setReactions((current) =>
      current.filter((reaction) => reaction.id !== id)
    );
  }, 4000);

  return;
}


if (data.type !== "hand") return;

      const identity = data.identity || participant.identity;
      const name =
        data.name ||
        participant.name ||
        participant.identity ||
        "A participant";

      setRaisedHands((current) => ({
        ...current,
        [identity]: Boolean(data.raised),
      }));

      if (
        data.raised &&
        identity !== room.localParticipant.identity
      ) {
        showToast(`${name} raised their hand`);
      }
    } catch (error) {
      console.error("Hand-raise error:", error);
    }
  };

  room.on(RoomEvent.DataReceived, handleHandRaise);

  return () => {
    room.off(RoomEvent.DataReceived, handleHandRaise);
  };
}, [room]);

  useEffect(() => {
  if (!isHost || !meetingId) return;

  let active = true;
  let loading = false;

  async function checkJoinRequests() {
    if (loading) return;
    loading = true;

    try {
      const data = await api(`/meetings/${meetingId}/requests`);
      if (!active || !Array.isArray(data)) return;

      const pending = data.filter(
        (request) => request.status === "PENDING"
      );

      requestsInitialized.current = true;

const newRequest = pending.find((request) => {
  const key = `${request.type}-${request.id}`;
  if (knownRequestIds.current.has(key)) return false;

  knownRequestIds.current.add(key);
  return true;
});

      if (newRequest) {
        setJoinAlert(newRequest);

        try {
          const AudioContextClass =
            window.AudioContext || window.webkitAudioContext;

          if (AudioContextClass) {
            const audio = new AudioContextClass();
            await audio.resume();

            const oscillator = audio.createOscillator();
            const gain = audio.createGain();

            oscillator.connect(gain);
            gain.connect(audio.destination);
            oscillator.frequency.value = 880;
            gain.gain.value = 0.15;

            oscillator.start();
            oscillator.stop(audio.currentTime + 0.2);
            oscillator.onended = () => audio.close();
          }
        } catch (error) {
          console.warn("Join notification sound unavailable:", error);
        }
      }
    } catch (error) {
      console.error("Unable to check join requests:", error);
    } finally {
      loading = false;
    }
  }

  checkJoinRequests();
  const timer = window.setInterval(checkJoinRequests, 2000);

  return () => {
    active = false;
    window.clearInterval(timer);
  };
}, [isHost, meetingId]);

async function respondToJoinAlert(status) {
  if (!joinAlert || alertProcessing) return;

  setAlertProcessing(true);

  try {
    await api(
      `/meetings/${meetingId}/requests/${joinAlert.id}`,
      {
        method: "POST",
        body: JSON.stringify({ status }),
      }
    );

    setJoinAlert(null);

    if (status === "APPROVED") {
      showToast(`${joinAlert.name} approved`);
    } else {
      showToast(`${joinAlert.name} rejected`);
    }
  } catch (error) {
    showToast(error.message || "Unable to process join request");
  } finally {
    setAlertProcessing(false);
  }
}

  function showToast(text) {
    setToast(text);

    window.setTimeout(() => {
      setToast("");
    }, 2200);
  }

  async function copyMeetingLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      showToast("Meeting link copied");
    } catch {
      showToast("Unable to copy link");
    }
    onCopy?.();
  }

  async function addOthers() {
    const shareData = {
      title: meetingName || "TCT Meet",
      text: "Join my meeting on TCT Meet",
      url: window.location.href,
    };
    if (navigator.share) {
      try {
        await navigator.share(shareData);
        return;
      } catch (error) {
        if (error?.name === "AbortError") return;
      }
    }
    await copyMeetingLink();
  }

  function leaveMeeting() {
    const confirmed = window.confirm(
      "Leave this meeting?"
    );

    if (!confirmed) return;

    onLeave?.();
  }

  function openWhiteboard() {
    if (isHost) {
      board.setState({ open: !board.state.open });
      if (!board.state.open) setStageView("board");
      return;
    }
    if (board.state.open) {
      setBoardHidden((hidden) => !hidden);
      setStageView("board");
      return;
    }
    showToast("The tutor has not opened the whiteboard yet");
  }

  return (
    <div className="tct-meeting-shell">
      <MeetingTopBar
      meetingName={meetingName}
      participantCount={participants.length}
      onMeetingDetails={() => setShowMeetingReady(true)}
      net={net}
      recording={recordingOn}
      />
      {net.warn && !netWarnClosed && (
        <div className="tct-net-warning" role="status">
          <span>
            Your internet is weak{net.saver ? " – other people's video is paused to keep the sound clear" : ""}.
            {room.localParticipant.isCameraEnabled ? " Turning off your camera can help." : ""}
          </span>
          {room.localParticipant.isCameraEnabled && (
            <button type="button" onClick={() => room.localParticipant.setCameraEnabled(false).catch(() => {})}>
              Turn off my camera
            </button>
          )}
          <button type="button" aria-label="Close" onClick={() => setNetWarnClosed(true)}>
            ×
          </button>
        </div>
      )}

      <main className="tct-meeting-main">
      
<PinContext.Provider value={pinContext}>
<section
  className={`tct-video-area ${
    layout.mode === "stage" ? "tct-video-area-sharing" : ""
  }`}
>
  {layout.mode === "stage" ? (
    // 2026-12-13: stage = the pinned tile, or every shared screen at once, or the whiteboard; the rest at the side.
    <div className="tct-presentation-layout">
      <div className="tct-stage-main">
        {layout.pinned && (
          <div className="tct-pin-banner">
            <PinIcon />
            <span>{pinned.byHost ? "Pinned by the tutor for everyone" : "Pinned for you"}</span>
            <button
              type="button"
              onClick={() => {
                if (!pinned.byHost) pins.pinForMe(null);
                else if (isHost) pins.pinForAll(null);
                else pins.pinForMe(NO_PIN);
              }}
            >
              Unpin
            </button>
          </div>
        )}

        {layout.stage[0] === BOARD_KEY ? (
          <div className="tct-board-stage">
            {!layout.pinned && activeScreenShares.length > 0 && (
              <button type="button" className="tct-stage-switch" onClick={() => setStageView("screen")}>
                {activeScreenShares.length > 1 ? "Show shared screens" : "Show shared screen"}
              </button>
            )}
            <ClassWhiteboard
              store={board}
              isHost={isHost}
              canDraw={canDraw}
              title={meetingName}
              onClose={() => board.setState({ open: false })}
              onHide={() => setBoardHidden(true)}
            />
          </div>
        ) : pinnedCamera ? (
          <div className="tct-stage-camera">
            <ParticipantTile
              participant={pinnedCamera}
              large
              isLocal={pinnedCamera.isLocal}
              handRaised={Boolean(raisedHands?.[pinnedCamera.identity])}
            />
          </div>
        ) : (
          <div className={`tct-shared-screen tct-stage-screens count-${layout.stage.length}`}>
            {!layout.pinned && boardOpen && (
              <button type="button" className="tct-stage-switch" onClick={() => setStageView("board")}>
                Show whiteboard
              </button>
            )}
            {layout.stage
              .map((key) => screenTrackOf(key.slice(7)))
              .filter(Boolean)
              .map((trackRef) => (
                <ScreenTile key={trackRef.participant.identity} trackRef={trackRef} />
              ))}
          </div>
        )}
      </div>

      <aside className="tct-presentation-participants" aria-label="Meeting participants">
        <ParticipantsGrid
          raisedHands={raisedHands}
          mode="sidebar"
          hiddenIdentity={layout.hiddenCamera}
          extraTiles={
            layout.sideScreens.length || layout.sideBoard ? (
              <>
                {layout.sideScreens
                  .map((id) => screenTrackOf(id))
                  .filter(Boolean)
                  .map((trackRef) => (
                    <ScreenTile key={`screen-${trackRef.participant.identity}`} trackRef={trackRef} small />
                  ))}
                {layout.sideBoard && <BoardThumb key="board" />}
              </>
            ) : null
          }
        />
      </aside>
    </div>
  ) : (
    <ParticipantsGrid raisedHands={raisedHands} />
  )}

  {reactions.map((reaction) => (
  <div
    key={reaction.id}
    className="tct-floating-reaction"
    title={reaction.name}
    style={{
      left: `${reaction.left ?? 50}%`,
      "--tct-drift": `${reaction.drift ?? 0}px`,
      "--tct-rise": `${reaction.rise ?? 350}px`,
      "--tct-spin": `${reaction.spin ?? 0}deg`,
      fontSize: `${reaction.size ?? 48}px`,
    }}
  >
    <span className="tct-floating-reaction-emoji">{reaction.emoji}</span>
    {/* 2026-12-14: who sent it */}
    <span className="tct-floating-reaction-name">{reaction.name}</span>
  </div>
))}

</section>
</PinContext.Provider>

      <LiveCaptions enabled={captions} />

        <ChatPanel
          onClose={() => setSidePanel(null)}
          isOpen={sidePanel === "chat"}
          onUnreadChange={setUnreadChat}
          onIncoming={showChatPopup}
          meetingId={meetingId}
          canSave={!isObserver}
        />

        {sidePanel === "polls" && isHost && (
          <PollsPanel meetingId={meetingId} room={room} onClose={() => setSidePanel(null)} onToast={showToast} />
        )}

        {sidePanel === "staff" && isHost && isLms && (
          <StaffPanel meetingId={meetingId} room={room} onClose={() => setSidePanel(null)} onToast={showToast} />
        )}

        {sidePanel === "files" && (
          <FilesPanel
            meetingId={meetingId}
            isHost={isHost}
            canUpload={!isObserver}
            selfId={room.localParticipant.identity}
            refreshKey={filesKey}
            onClose={() => setSidePanel(null)}
            onToast={showToast}
          />
        )}

        {sidePanel === "people" && (
          <PeoplePanel
          onClose={() => setSidePanel(null)}
          meetingId={meetingId}
          isHost={isHost}
          locked={locked}
          onLockedChange={setLocked}
          onResult={showToast}
          />
        )}
      </main>

      <MeetingControls
        captions={captions}
        setCaptions={setCaptions}
        onLeave={leaveMeeting}
        onWhiteboard={openWhiteboard}
        whiteboardOpen={boardOpen}
        onReactions={() => showToast("Reactions")}
        onLocalReaction={addLocalReaction}
        onHandRaise={(next, name) => {
  setRaisedHands((current) => ({
    ...current,
    [room.localParticipant.identity]: next,
  }));

  if (next) {
    showToast(`${name} raised their hand`);
  }
}}
        onChat={() => {
          setChatPopup(null);
          setSidePanel(
            sidePanel === "chat" ? null : "chat"
          );
        }}
        unreadChat={unreadChat}
        onPeople={() =>
          setSidePanel(
            sidePanel === "people" ? null : "people"
          )
        }
        onFiles={() => {
          setUnreadFiles(0);
          setSidePanel(sidePanel === "files" ? null : "files");
        }}
        unreadFiles={unreadFiles}
        onPolls={isHost ? () => setSidePanel(sidePanel === "polls" ? null : "polls") : null}
        onStaff={
          isHost && isLms
            ? () => {
                setUnreadStaff(0);
                setSidePanel(sidePanel === "staff" ? null : "staff");
              }
            : null
        }
        unreadStaff={unreadStaff}
        recordControl={
          isHost && recordingMode === "tutor" ? (
            <button
              type="button"
              className={`tct-rec-button ${recordingOn ? "on" : ""}`}
              onClick={toggleRecording}
              disabled={recBusy}
              title={recordingOn ? "Stop recording" : "Record this class"}
              aria-label={recordingOn ? "Stop recording" : "Record this class"}
            >
              <i /> {recordingOn ? "Stop" : "Rec"}
            </button>
          ) : null
        }
      />

      {joinAlert && (
  <div className="tct-join-alert-overlay">
    <div
      className="tct-join-alert"
      role="alertdialog"
      aria-modal="true"
      aria-label="Join meeting request"
    >
      <div className="tct-join-alert-icon">👋</div>

      <h3>Someone wants to join</h3>

      <p>
        <strong>{joinAlert.name}</strong> wants to join the meeting.
      </p>

      <span className="tct-join-alert-type">
        {joinAlert.type === "GUEST" ? "Guest" : "Registered user"}
      </span>

      <div className="tct-join-alert-actions">
        <button
          className="secondary"
          disabled={alertProcessing}
          onClick={() => respondToJoinAlert("REJECTED")}
        >
          Reject
        </button>

        <button
          className="primary"
          disabled={alertProcessing}
          onClick={() => respondToJoinAlert("APPROVED")}
        >
          {alertProcessing ? "Processing..." : "Approve"}
        </button>
      </div>
    </div>
  </div>
)}

{showMeetingReady && isHost && (
  <div className="tct-ready-overlay" role="presentation">
    <section className="tct-ready-dialog" role="dialog" aria-modal="true" aria-labelledby="tct-ready-title">
      <div className="tct-ready-heading">
        <h2 id="tct-ready-title">Your meeting's ready</h2>
        <button type="button" className="tct-ready-close" aria-label="Close meeting ready dialog" onClick={() => setShowMeetingReady(false)}>×</button>
      </div>
      <button type="button" className="tct-ready-add" onClick={addOthers}><PeopleIcon /><span>Add others</span></button>
      <p className="tct-ready-description">Or share this meeting link with others you want in the meeting</p>
      <div className="tct-ready-link-row">
        <span>{window.location.href}</span>
        <button type="button" onClick={copyMeetingLink} aria-label="Copy meeting link" title="Copy meeting link"><CopyIcon /></button>
      </div>
      <div className="tct-ready-permission"><span className="tct-ready-shield">✓</span><p>People who use this meeting link may need permission before they can join.</p></div>
      <p className="tct-ready-identity">Joined as {room.localParticipant.name || room.localParticipant.identity || "You"}</p>
    </section>
  </div>
)}

{toast && (
  <div className="tct-toast">{toast}</div>
)}
{chatPopup && sidePanel !== "chat" && (
  <button
    type="button"
    className="tct-chat-popup"
    onClick={() => {
      setChatPopup(null);
      setSidePanel("chat");
    }}
    title="Open chat"
  >
    <span className="tct-chat-popup-name">{chatPopup.name}</span>
    <span className="tct-chat-popup-text">
      {chatPopup.text.length > 120 ? `${chatPopup.text.slice(0, 120)}…` : chatPopup.text}
    </span>
    {unreadChat > 1 && <span className="tct-chat-popup-more">{unreadChat} new messages – click to open the chat</span>}
  </button>
)}
{!isHost && !isObserver && <StudentPollCard meetingId={meetingId} room={room} />}
{classNotice && (
  <div className="tct-class-notice" role="status">
    <span>{classNotice}</span>
    <button type="button" aria-label="Close" onClick={() => setClassNotice("")}>×</button>
  </div>
)}

<WhisperCaptions enabled={captions} />

<RoomAudioRenderer />
{/* Phones and some browsers block sound until a tap: this button appears only then. */}
<StartAudio label="Tap here to turn on the class sound" className="tct-start-audio" />
    </div>
  );
}

/* =========================================================
   MAIN COMPONENT
========================================================= */

export default function MeetingRoom() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [meeting, setMeeting] = useState(null);
  const [join, setJoin] = useState(null);
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");
  // device check choices (PreJoin) – camera / microphone on or off, chosen devices
  const [choices, setChoices] = useState(null);
  const [deviceNotice, setDeviceNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    let timer = null;

    async function loadMeeting() {
      try {
        const data = await api(`/meetings/${id}`);
        if (cancelled) return;
        setMeeting(data);
        return data;
      } catch (e) {
        if (!cancelled) {
          setError(e.message || "Unable to load this meeting.");
          setStatus("error");
        }
        return null;
      }
    }

    async function connect() {
      try {
        const data = await api(`/meetings/${id}/join`, {
          method: "POST",
          body: "{}",
        });

        if (cancelled) return;

        if (!data?.token || !data?.serverUrl) {
          throw new Error("Meeting connection information is missing.");
        }

        setJoin(data);
        // Device check first; hidden LMS observers cannot use camera or microphone, so they go straight in.
        setStatus(data.meeting?.observer ? "connected" : "prejoin");
      } catch (e) {
        if (!cancelled) {
          if (e.status === 403 && e.data?.waiting) {
            setStatus("waiting");
            pollApproval();
          } else {
            setError(e.message || "Unable to join meeting.");
            setStatus(e.status === 423 ? "locked" : "error");
          }
        }
      }
    }

    async function pollApproval() {
      if (cancelled) return;

      try {
        const response = await api(`/meetings/${id}/join-status`);
        if (cancelled) return;

        if (response.status === "APPROVED") {
          await connect();
          return;
        }

        if (response.status === "REJECTED") {
          setError("The host has not let you in (your request was declined, or you were removed from this class). If this is a mistake, ask the host or tutor to let you back in.");
          setStatus("error");
          return;
        }
      } catch (e) {
        if (!cancelled) {
          setError(e.message || "Unable to check the waiting room.");
          setStatus("error");
        }
        return;
      }

      timer = window.setTimeout(pollApproval, 2000);
    }

    async function start() {
      const data = await loadMeeting();
      if (!data || cancelled) return;

      if (data.locked) {
        // Hosts can still enter a locked room; the backend enforces access.
      }

      try {
        const response = await api(`/meetings/${id}/request-join`, {
          method: "POST",
          body: "{}",
        });

        if (cancelled) return;

        if (response.status === "APPROVED") {
          await connect();
        } else {
          setStatus("waiting");
          pollApproval();
        }
      } catch (e) {
        if (!cancelled) {
          setError(e.message || "Unable to request access to the meeting.");
          setStatus(e.status === 423 ? "locked" : "error");
        }
      }
    }

    start();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [id]);

  if (status === "loading") {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-spinner" />
          <h2>Preparing your classroom</h2>
          <p>Connecting to TCT Meet…</p>
        </div>
      </div>
    );
  }

  if (status === "waiting") {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-icon">⏳</div>
          <span className="state-kicker">WAITING ROOM</span>
          <h2>Waiting for the host</h2>
          <p className="state-meeting-name">{meeting?.title || "TCT Meet"}</p>
          <p>Your request has been sent. You will enter automatically when the host allows you.</p>
          <button className="secondary" onClick={() => navigate("/")}>Leave waiting room</button>
        </div>
      </div>
    );
  }

  if (status === "locked") {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-icon">🔒</div>
          <span className="state-kicker">ACCESS RESTRICTED</span>
          <h2>Meeting locked</h2>
          <p>The host has locked this meeting.</p>
          <Link className="secondary" to="/">Back to dashboard</Link>
        </div>
      </div>
    );
  }

  if (status === "prejoin" && join?.token) {
    return (
      <PreJoin
        title={join.meeting?.title || meeting?.title}
        isHost={join.meeting?.isHost === true}
        recordingMode={join.meeting?.recordingMode || "off"}
        onJoin={(c) => {
          setChoices(c);
          setStatus("connected");
        }}
      />
    );
  }

  if (status === "removed") {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-icon">🚪</div>
          <span className="state-kicker">REMOVED</span>
          <h2>You were removed from this class</h2>
          <p>{error}</p>
        </div>
      </div>
    );
  }

  if (status === "error" || error) {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-icon error">!</div>
          <span className="state-kicker">MEETING ERROR</span>
          <h2>Unable to join meeting</h2>
          <p>{error || "Something went wrong while connecting to the classroom."}</p>
          <div className="state-actions">
            <button className="primary" onClick={() => window.location.reload()}>Try again</button>
            <Link className="secondary" to="/">Back to dashboard</Link>
          </div>
        </div>
      </div>
    );
  }

  if (!join?.token || !join?.serverUrl) {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-icon error">!</div>
          <h2>Unable to join meeting</h2>
          <p>The meeting connection information is missing.</p>
          <button className="primary" onClick={() => window.location.reload()}>Try again</button>
        </div>
      </div>
    );
  }

  return (
    <LiveKitRoom
      token={join.token}
      serverUrl={join.serverUrl}
      connect={true}
      audio={choices?.micOn ? (choices.audioDeviceId ? { deviceId: choices.audioDeviceId } : true) : false}
      video={choices?.camOn ? (choices.videoDeviceId ? { ...CAMERA_CAPTURE, deviceId: choices.videoDeviceId } : true) : false}
      options={{
        adaptiveStream: true,
        dynacast: true,
        // devices chosen in the device check are also used when the camera / microphone is turned on later
        ...(choices?.audioDeviceId ? { audioCaptureDefaults: { deviceId: choices.audioDeviceId } } : {}),
        videoCaptureDefaults: {
          ...CAMERA_CAPTURE,
          ...(choices?.videoDeviceId ? { deviceId: choices.videoDeviceId } : {}),
        },
        publishDefaults: CAMERA_PUBLISH,
        ...(choices?.outputDeviceId ? { audioOutput: { deviceId: choices.outputDeviceId } } : {}),
      }}
      onDisconnected={(reason) => {
        // Removed by the tutor: say so here instead of the home page.
        if (reason === DisconnectReason.PARTICIPANT_REMOVED && lastServerNotice.action === "host-changed") {
          // 2026-12-13: the LMS gave this class to another tutor (substitute / tutor change).
          setError("This class has been given to another tutor in the TCT LMS, so you are no longer its tutor. Please check with your coordinator or Operations.");
          setStatus("removed");
          return;
        }
        if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
          setError("The tutor removed you from this class. If this is a mistake, ask the tutor to let you back in, then join again.");
          setStatus("removed");
          return;
        }
        // 2026-12-13 ("logged out after 5 seconds"): say why the class closed instead of going home silently.
        const why = disconnectText(reason);
        if (why) {
          setError(why);
          setStatus("error");
          return;
        }
        navigate("/");
      }}
      onError={(err) => {
        // A camera / microphone problem (blocked, busy, missing) must not end the class: join without it and explain.
        if (isDeviceError(err)) {
          console.warn("Camera / microphone problem:", err);
          setDeviceNotice(deviceNoticeText(err));
          return;
        }
        console.error("LiveKit connection error:", err);
        setError(err?.message || "Meeting connection error.");
        setStatus("error");
      }}
      onMediaDeviceFailure={(failure) => setDeviceNotice(deviceNoticeText({ name: String(failure || "") }))}
      data-lk-theme="default"
      className="tct-livekit-room"
    >
      <MeetingContent
  meetingName={join.meeting?.title || meeting?.title || "TCT Meet"}
  meetingId={id}
  isHost={join.meeting?.isHost === true}
  hostId={join.meeting?.hostId}
  initialLocked={Boolean(meeting?.locked)}
  deviceNotice={deviceNotice}
  isLms={join.meeting?.lms === true}
  recordingMode={join.meeting?.recordingMode || "off"}
  onLeave={() => navigate("/")}
/>
    </LiveKitRoom>
  );
}
