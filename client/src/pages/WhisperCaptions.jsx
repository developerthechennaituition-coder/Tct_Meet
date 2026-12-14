
import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";

const WHISPER_URL = "http://127.0.0.1:5001/transcribe";
const CLIP_MS = 2500;

export default function WhisperCaptions({ enabled }) {
  const room = useRoomContext();

  useEffect(() => {
    if (!enabled || !room) return;

    let stopped = false;
    let stream;
    let timer;
    let activeRecorder;
    let busy = false;
    let lastText = "";

    async function transcribeClip(blob) {
      if (stopped || !blob || blob.size === 0) return;

      busy = true;

      try {
        const formData = new FormData();
        formData.append("audio", blob, "audio.webm");

        const response = await fetch(WHISPER_URL, {
          method: "POST",
          body: formData,
        });

        if (!response.ok) {
          throw new Error(`Whisper returned ${response.status}`);
        }

        const result = await response.json();
        const text = result.text?.trim();

        if (text && !stopped && text !== lastText) {
          lastText = text;

          const speaker = room.localParticipant;

          await speaker.publishData(
            new TextEncoder().encode(
              JSON.stringify({
                type: "caption",
                text,
                name: speaker.name || speaker.identity || "Participant",
              })
            ),
            { reliable: true }
          );
        }
      } catch (error) {
        console.error("Caption transcription failed:", error);
      } finally {
        busy = false;
      }
    }

    async function captureClip() {
      if (stopped || busy || !stream) return;

      try {
        const recorder = new MediaRecorder(stream);
        activeRecorder = recorder;
        const chunks = [];

        recorder.ondataavailable = (event) => {
          if (event.data?.size) chunks.push(event.data);
        };

        recorder.onstop = () => {
          if (stopped) return;

          const blob = new Blob(chunks, {
            type: recorder.mimeType || "audio/webm",
          });

          void transcribeClip(blob);
        };

        recorder.start();

        window.setTimeout(() => {
          if (recorder.state === "recording") recorder.stop();
        }, CLIP_MS);
      } catch (error) {
        console.error("Audio clip recording failed:", error);
      }
    }

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
          },
        });

        if (stopped) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        void captureClip();
        timer = window.setInterval(captureClip, CLIP_MS + 500);
      } catch (error) {
        console.error("Unable to start captions:", error);
      }
    }

    void start();

    return () => {
      stopped = true;
      window.clearInterval(timer);

      if (activeRecorder?.state === "recording") {
        activeRecorder.stop();
      }

      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [enabled, room]);

  return null;
}
