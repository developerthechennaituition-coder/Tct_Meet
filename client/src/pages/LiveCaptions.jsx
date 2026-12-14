
import { useEffect, useRef, useState } from "react";
import { useRoomContext } from "@livekit/components-react";
import { RoomEvent } from "livekit-client";

export default function LiveCaptions({ enabled }) {
  const room = useRoomContext();
  const [entries, setEntries] = useState([]);
  const [atBottom, setAtBottom] = useState(true);
  const listRef = useRef(null);
  const lastCaptionRef = useRef("");

  useEffect(() => {
    if (!enabled || !room) return;

    const decoder = new TextDecoder();

    function handleDataReceived(payload, participant) {
      try {
        const data = JSON.parse(decoder.decode(payload));
        if (data.type !== "caption" || !data.text?.trim()) return;

        const text = data.text.trim();
        const name =
          data.name ||
          participant?.name ||
          participant?.identity ||
          "Participant";

        const key = `${name}:${text}`;
        if (lastCaptionRef.current === key) return;
        lastCaptionRef.current = key;

        setEntries([
        {
        id: `${Date.now()}-${Math.random()}`,
        name,
        text,
         },
        ]);

        window.clearTimeout(window.__tctCaptionTimer);
        window.__tctCaptionTimer = window.setTimeout(() => {
        setEntries([]);
        }, 1000);
      } catch {
        // Ignore unrelated LiveKit data messages.
      }
    }

    room.on(RoomEvent.DataReceived, handleDataReceived);

    return () => {
      room.off(RoomEvent.DataReceived, handleDataReceived);
    };
  }, [enabled, room]);

  useEffect(() => {
    if (!enabled || !atBottom || !listRef.current) return;

    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries, enabled, atBottom]);

  function handleScroll() {
    const element = listRef.current;
    if (!element) return;

    setAtBottom(
      element.scrollHeight - element.scrollTop - element.clientHeight < 40
    );
  }

  if (!enabled) return null;

  return (
    <section className="tct-cc-panel" aria-label="Live captions">
      <div className="tct-cc-header">
        <div>
          <strong>Live captions</strong>
          <span>Speech transcript</span>
        </div>
        <span className="tct-cc-live">
          <span />
          LIVE
        </span>
      </div>

      <div
        className="tct-cc-transcript"
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
      >
        {entries.length === 0 ? (
          <div className="tct-cc-empty">
            Captions will appear here when someone speaks.
          </div>
        ) : (
          entries.map((entry) => (
            <article className="tct-cc-entry" key={entry.id}>
              <strong>{entry.name}</strong>
              <p>{entry.text}</p>
            </article>
          ))
        )}
      </div>

      {!atBottom && (
        <button
          className="tct-cc-jump"
          type="button"
          onClick={() => {
            if (listRef.current) {
              listRef.current.scrollTop = listRef.current.scrollHeight;
            }
            setAtBottom(true);
          }}
        >
          ↓ Jump to bottom
        </button>
      )}
    </section>
  );
}
