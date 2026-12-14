// Pin for me / pin for everyone (2026-12-13). Rules: stage.js.
// "For everyone" is the host's: sent on PIN_TOPIC, and sent again to anyone who joins later or asks.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConnectionState, RoomEvent } from "livekit-client";
import { PIN_TOPIC, pinMessage, readPinMessage } from "./stage";

export function usePins(room, { hostId, isHost }) {
  const [mine, setMine] = useState(null);
  const [all, setAll] = useState(null);
  const allRef = useRef(null);
  allRef.current = all;

  const send = useCallback(
    (msg, to) => {
      if (!room || room.state !== ConnectionState.Connected) return;
      const data = new TextEncoder().encode(JSON.stringify(msg));
      room.localParticipant
        .publishData(data, { reliable: true, topic: PIN_TOPIC, ...(to ? { destinationIdentities: to } : {}) })
        .catch((e) => console.warn("Pin message not sent:", e));
    },
    [room]
  );

  useEffect(() => {
    if (!room) return undefined;
    const onData = (payload, participant, _kind, topic) => {
      if (topic !== PIN_TOPIC || !participant) return;
      let data;
      try {
        data = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      // someone who joined late asks the host what is pinned for everyone
      if (data?.type === "pin-ask") {
        if (isHost) send(pinMessage(allRef.current), [participant.identity]);
        return;
      }
      const pin = readPinMessage(data, participant.identity, hostId);
      if (!pin) return;
      // the host's new pin for everyone replaces my own pin (an answer to my question repeats the same pin: keep mine)
      if (pin.key && pin.key !== allRef.current) setMine(null);
      setAll(pin.key);
    };
    const ask = () => {
      if (!isHost) send({ type: "pin-ask" }, hostId ? [hostId] : undefined);
    };
    const onJoined = (participant) => {
      if (isHost && allRef.current) send(pinMessage(allRef.current), [participant.identity]);
    };
    room.on(RoomEvent.DataReceived, onData);
    room.on(RoomEvent.Connected, ask);
    room.on(RoomEvent.ParticipantConnected, onJoined);
    if (room.state === ConnectionState.Connected) ask();
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      room.off(RoomEvent.Connected, ask);
      room.off(RoomEvent.ParticipantConnected, onJoined);
    };
  }, [room, hostId, isHost, send]);

  const pinForMe = useCallback((key) => setMine(key || null), []);
  const pinForAll = useCallback(
    (key) => {
      if (!isHost) return;
      setAll(key || null);
      setMine(null);
      send(pinMessage(key || null));
    },
    [isHost, send]
  );

  return useMemo(() => ({ mine, all, pinForMe, pinForAll }), [mine, all, pinForMe, pinForAll]);
}
