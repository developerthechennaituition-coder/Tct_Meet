// Watches my connection quality and applies "data saver" (pause other people's camera video). Rules: network.js.
import { useEffect, useRef, useState } from "react";
import { RoomEvent, Track } from "livekit-client";
import { nextNetState, SAVER_CHOICES } from "./network";

const CHOICE_KEY = "tct_data_saver";

function remoteCameraPublications(room) {
  const pubs = [];
  for (const p of room.remoteParticipants.values()) {
    const pub = p.getTrackPublication(Track.Source.Camera);
    if (pub) pubs.push(pub);
  }
  return pubs;
}

export function useNetworkGuard(room) {
  const [choice, setChoiceState] = useState(() => {
    const saved = localStorage.getItem(CHOICE_KEY);
    return SAVER_CHOICES.includes(saved) ? saved : "auto";
  });
  const [net, setNet] = useState(() => nextNetState({ choice }, "unknown", Date.now()));
  const stateRef = useRef(net);
  const qualityRef = useRef("unknown");

  // quality events + a 1 s tick (the timers count while the quality stays the same)
  useEffect(() => {
    if (!room) return undefined;
    const onQuality = (quality, participant) => {
      if (participant?.isLocal) qualityRef.current = String(quality || "unknown");
    };
    qualityRef.current = String(room.localParticipant?.connectionQuality || "unknown");
    const tick = () => {
      const next = nextNetState({ ...stateRef.current, choice: stateRef.current.choice }, qualityRef.current, Date.now());
      const prev = stateRef.current;
      stateRef.current = next;
      if (next.quality !== prev.quality || next.saver !== prev.saver || next.warn !== prev.warn) setNet(next);
    };
    room.on(RoomEvent.ConnectionQualityChanged, onQuality);
    const timer = window.setInterval(tick, 1000);
    return () => {
      room.off(RoomEvent.ConnectionQualityChanged, onQuality);
      window.clearInterval(timer);
    };
  }, [room]);

  function setChoice(value) {
    if (!SAVER_CHOICES.includes(value)) return;
    localStorage.setItem(CHOICE_KEY, value);
    setChoiceState(value);
    const next = nextNetState({ ...stateRef.current, choice: value }, qualityRef.current, Date.now());
    stateRef.current = next;
    setNet(next);
  }

  // apply: pause / resume other people's camera video (screen share and audio are never paused)
  const saver = net.saver;
  useEffect(() => {
    if (!room) return undefined;
    for (const pub of remoteCameraPublications(room)) {
      if (pub.isSubscribed === saver) pub.setSubscribed(!saver);
    }
    if (!saver) return undefined;
    const onPublished = (pub) => {
      if (pub.source === Track.Source.Camera) pub.setSubscribed(false);
    };
    room.on(RoomEvent.TrackPublished, onPublished);
    return () => room.off(RoomEvent.TrackPublished, onPublished);
  }, [room, saver]);

  return { ...net, choice, setChoice };
}
