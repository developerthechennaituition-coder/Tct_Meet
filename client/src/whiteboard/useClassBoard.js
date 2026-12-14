// Connects the shared whiteboard (boardStore.js) to the LiveKit room and the TCT Meet server (2026-12-12).
//  - messages: LiveKit data channel, topic "tct-wb"
//  - joining: load the saved board from the server, then ask the people in the room for the latest ("q")
//  - the host's browser saves the board on the server a few seconds after each change
import { useEffect, useMemo, useReducer } from "react";
import { ConnectionState, RoomEvent } from "livekit-client";
import { api } from "../api";
import { BoardStore, shouldAnswer } from "./boardStore";

export const BOARD_TOPIC = "tct-wb";
const SAVE_AFTER_MS = 3000;

export function useClassBoard({ room, meetingId, hostId, isHost }) {
  const [, refresh] = useReducer((n) => n + 1, 0);

  const store = useMemo(() => {
    const encoder = new TextEncoder();
    return new BoardStore({
      selfId: () => room.localParticipant?.identity || "",
      send: (msg, to) => {
        if (room.state !== ConnectionState.Connected) return;
        if (room.localParticipant?.permissions && room.localParticipant.permissions.canPublishData === false) return;
        room.localParticipant
          .publishData(encoder.encode(JSON.stringify(msg)), {
            reliable: true,
            topic: BOARD_TOPIC,
            ...(to ? { destinationIdentities: to } : {}),
          })
          .catch(() => {});
      },
    });
  }, [room]);

  // board state changes (open / page / drawing allowed) re-render the room
  useEffect(() => store.subscribe((kind) => kind === "state" && refresh()), [store]);

  useEffect(() => {
    const decoder = new TextDecoder();

    const onData = (payload, participant, _kind, topic) => {
      if (topic !== BOARD_TOPIC || !participant || !payload) return;
      let msg;
      try {
        msg = JSON.parse(decoder.decode(payload));
      } catch {
        return;
      }
      if (msg?.t === "q") {
        const present = [room.localParticipant.identity, ...[...room.remoteParticipants.values()].map((p) => p.identity)];
        if (shouldAnswer(room.localParticipant.identity, participant.identity, hostId, present)) {
          for (const m of store.syncMessages()) store.send(m, [participant.identity]);
        }
        return;
      }
      store.receive(msg, participant.identity, Boolean(hostId) && participant.identity === hostId);
    };

    const onLeft = (participant) => store.participantLeft(participant.identity);

    let loadedOnce = false;
    const onConnected = async () => {
      if (loadedOnce) return;
      loadedOnce = true;
      try {
        const saved = await api(`/meetings/${meetingId}/whiteboard`);
        if (saved?.data) store.loadSnapshot(JSON.parse(saved.data));
      } catch {
        // guests / no saved board: the people in the room answer the "q" below
      }
      store.loaded = true;
      store.send({ t: "q" });
    };

    room.on(RoomEvent.DataReceived, onData);
    room.on(RoomEvent.ParticipantDisconnected, onLeft);
    room.on(RoomEvent.Connected, onConnected);
    if (room.state === ConnectionState.Connected) onConnected();

    return () => {
      room.off(RoomEvent.DataReceived, onData);
      room.off(RoomEvent.ParticipantDisconnected, onLeft);
      room.off(RoomEvent.Connected, onConnected);
    };
  }, [room, store, meetingId, hostId]);

  // Host: save the board on the server a few seconds after a change (never before the saved copy was loaded).
  useEffect(() => {
    if (!isHost || !meetingId) return undefined;
    let timer = null;
    let savedAt = store.changes;
    let warned = false;

    const save = async () => {
      timer = null;
      if (!store.loaded || store.changes === savedAt) return;
      const at = store.changes;
      try {
        await api(`/meetings/${meetingId}/whiteboard`, {
          method: "PUT",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify(store.snapshot()),
        });
        savedAt = at;
      } catch (error) {
        if (!warned) console.warn("Whiteboard not saved:", error?.message || error);
        warned = true;
      }
    };

    const off = store.subscribe((kind) => {
      if (kind === "live" || timer) return;
      timer = setTimeout(save, SAVE_AFTER_MS);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
      save();
    };
  }, [store, isHost, meetingId]);

  return store;
}
