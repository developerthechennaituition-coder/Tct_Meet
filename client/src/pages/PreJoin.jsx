// Device check before joining the class (2026-12-12): camera preview, microphone level, speaker test, device choice,
// join with camera / microphone on or off. Clear help when the browser blocks the camera or another app is using it.
// Choices are remembered on this device (localStorage "tct_prejoin").
import React, { useCallback, useEffect, useRef, useState } from "react";

const KEY = "tct_prejoin";

function readSaved() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}") || {};
  } catch {
    return {};
  }
}

// 2026-12-13 default mute: everyone except the host starts with the microphone OFF (two people joining at once made
// noise). They can still tick "Join with microphone on" here or unmute in the class. The host keeps the last choice.
export function loadChoices(isHost = false) {
  const saved = readSaved();
  return {
    audioDeviceId: String(saved.audioDeviceId || ""),
    videoDeviceId: String(saved.videoDeviceId || ""),
    outputDeviceId: String(saved.outputDeviceId || ""),
    micOn: isHost ? saved.micOn !== false : false,
    camOn: saved.camOn !== false,
  };
}

/** What went wrong with getUserMedia, in plain words. */
export function deviceProblem(error, what) {
  const name = error?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return {
      code: "blocked",
      text: `Your browser is blocking the ${what}. Click the ${what} or lock icon next to the web address, choose Allow, then click "Check again".`,
    };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return { code: "missing", text: `No ${what} was found. Connect one, then click "Check again".` };
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return {
      code: "busy",
      text: `The ${what} is being used by another app (Zoom, Teams, another tab…). Close it, then click "Check again".`,
    };
  }
  return { code: "error", text: `The ${what} could not be started. Click "Check again", or join and try later.` };
}

/** A short beep as a WAV file, so the chosen speaker can be tested with an <audio> element (setSinkId). */
function beepUrl() {
  const rate = 22050;
  const seconds = 0.7;
  const n = Math.floor(rate * seconds);
  const buffer = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buffer);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i += 1) {
    const fade = Math.min(1, i / 800, (n - i) / 800);
    v.setInt16(44 + i * 2, Math.sin((2 * Math.PI * 660 * i) / rate) * 9000 * fade, true);
  }
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

const canPickSpeaker = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

export default function PreJoin({ title, isHost, onJoin, onCancel, recordingMode = "off" }) {
  const [choices, setChoices] = useState(() => loadChoices(isHost));
  const [devices, setDevices] = useState({ audioinput: [], videoinput: [], audiooutput: [] });
  const [camProblem, setCamProblem] = useState(null);
  const [micProblem, setMicProblem] = useState(null);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  const [needsClick, setNeedsClick] = useState(false);
  const [checking, setChecking] = useState(true);
  const [speakerNote, setSpeakerNote] = useState("");
  const videoRef = useRef(null);
  const streams = useRef({ audio: null, video: null });
  const audioCtx = useRef(null);
  const frame = useRef(0);

  const stopKind = (kind) => {
    streams.current[kind]?.getTracks().forEach((t) => t.stop());
    streams.current[kind] = null;
  };

  const stopAll = useCallback(() => {
    stopKind("audio");
    stopKind("video");
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    audioCtx.current?.close().catch(() => {});
    audioCtx.current = null;
  }, []);

  async function listDevices() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices({
        audioinput: all.filter((d) => d.kind === "audioinput" && d.deviceId),
        videoinput: all.filter((d) => d.kind === "videoinput" && d.deviceId),
        audiooutput: all.filter((d) => d.kind === "audiooutput" && d.deviceId),
      });
    } catch {
      // keep empty lists
    }
  }

  function meter(stream) {
    if (frame.current) cancelAnimationFrame(frame.current);
    audioCtx.current?.close().catch(() => {});
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    audioCtx.current = ctx;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    setNeedsClick(ctx.state === "suspended");
    const loop = () => {
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const x of data) peak = Math.max(peak, Math.abs(x - 128));
      const value = Math.min(1, peak / 60);
      setLevel(value);
      if (value > 0.12) setHeard(true);
      frame.current = requestAnimationFrame(loop);
    };
    loop();
  }

  async function startVideo(deviceId) {
    stopKind("video");
    setCamProblem(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamProblem({ code: "error", text: "This browser cannot use a camera here. Please use Chrome, Edge or Safari." });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "user" },
      });
      streams.current.video = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
    } catch (error) {
      if (deviceId && error?.name === "OverconstrainedError") return startVideo(""); // remembered camera is gone
      setCamProblem(deviceProblem(error, "camera"));
    }
  }

  async function startAudio(deviceId) {
    stopKind("audio");
    setMicProblem(null);
    setHeard(false);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicProblem({ code: "error", text: "This browser cannot use a microphone here. Please use Chrome, Edge or Safari." });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      });
      streams.current.audio = stream;
      meter(stream);
    } catch (error) {
      if (deviceId && error?.name === "OverconstrainedError") return startAudio("");
      setMicProblem(deviceProblem(error, "microphone"));
    }
  }

  async function checkAll() {
    setChecking(true);
    await Promise.all([startVideo(choices.videoDeviceId), startAudio(choices.audioDeviceId)]);
    await listDevices(); // names are only visible after permission
    setChecking(false);
  }

  useEffect(() => {
    checkAll();
    const onChange = () => listDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
      stopAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Browsers keep audio off until the page is clicked once.
  function wakeAudio() {
    if (audioCtx.current?.state === "suspended") {
      audioCtx.current.resume().then(() => setNeedsClick(false)).catch(() => {});
    }
  }

  function pick(kind, deviceId) {
    setChoices((c) => ({ ...c, [kind]: deviceId }));
    if (kind === "videoDeviceId") startVideo(deviceId);
    if (kind === "audioDeviceId") startAudio(deviceId);
  }

  async function testSpeaker() {
    setSpeakerNote("");
    const url = beepUrl();
    const audio = new Audio(url);
    try {
      if (canPickSpeaker && choices.outputDeviceId) await audio.setSinkId(choices.outputDeviceId);
      await audio.play();
      setSpeakerNote("Did you hear a beep? If not, turn up the volume or choose another speaker.");
    } catch {
      setSpeakerNote("The test sound could not play. Check the volume and the speaker choice.");
    }
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  function join() {
    const final = {
      ...choices,
      micOn: choices.micOn && !micProblem,
      camOn: choices.camOn && !camProblem,
    };
    // the microphone choice is remembered for hosts only (others always start muted)
    const remembered = isHost ? choices : { ...choices, micOn: readSaved().micOn !== false };
    localStorage.setItem(KEY, JSON.stringify(remembered));
    stopAll(); // free the camera and microphone for the class
    onJoin(final);
  }

  const camOk = !camProblem && !checking;
  const micOk = !micProblem && !checking;
  const status = (ok, problem, okText) =>
    checking ? (
      <span className="tct-prejoin-status">Checking…</span>
    ) : ok ? (
      <span className="tct-prejoin-status ok">✓ {okText}</span>
    ) : (
      <span className="tct-prejoin-status bad">⚠ {problem?.text}</span>
    );

  return (
    <div className="tct-prejoin" onPointerDown={wakeAudio}>
      <div className="tct-prejoin-card">
        <div className="tct-prejoin-head">
          <span className="state-kicker">BEFORE YOU JOIN</span>
          <h2>{title || "Your class"}</h2>
          <p>Check your camera, microphone and speaker{isHost ? " before your students join you" : ""}.</p>
          {recordingMode !== "off" && (
            <p className="tct-prejoin-recnote">
              ● {recordingMode === "auto" ? "This class will be recorded." : "This class may be recorded by the tutor."} You will see a red
              "Recording" sign while it is recorded.
            </p>
          )}
        </div>

        <div className="tct-prejoin-grid">
          <div className="tct-prejoin-preview">
            {camProblem ? (
              <div className="tct-prejoin-novideo">📷</div>
            ) : (
              <video
                ref={(el) => {
                  videoRef.current = el;
                  if (el && streams.current.video && el.srcObject !== streams.current.video) el.srcObject = streams.current.video;
                }}
                autoPlay
                playsInline
                muted
              />
            )}
            {!choices.camOn && !camProblem && <div className="tct-prejoin-camoff">Camera will be off when you join</div>}
          </div>

          <div className="tct-prejoin-checks">
            <section>
              <div className="tct-prejoin-row">
                <strong>Camera</strong>
                <label className="tct-prejoin-toggle">
                  <input
                    type="checkbox"
                    checked={choices.camOn && !camProblem}
                    disabled={Boolean(camProblem)}
                    onChange={(e) => setChoices((c) => ({ ...c, camOn: e.target.checked }))}
                  />
                  Join with camera on
                </label>
              </div>
              {devices.videoinput.length > 1 && (
                <select value={choices.videoDeviceId} onChange={(e) => pick("videoDeviceId", e.target.value)} aria-label="Camera">
                  <option value="">Default camera</option>
                  {devices.videoinput.map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Camera ${i + 1}`}
                    </option>
                  ))}
                </select>
              )}
              {status(camOk, camProblem, "Camera is working")}
            </section>

            <section>
              <div className="tct-prejoin-row">
                <strong>Microphone</strong>
                <label className="tct-prejoin-toggle">
                  <input
                    type="checkbox"
                    checked={choices.micOn && !micProblem}
                    disabled={Boolean(micProblem)}
                    onChange={(e) => setChoices((c) => ({ ...c, micOn: e.target.checked }))}
                  />
                  Join with microphone on
                </label>
              </div>
              {devices.audioinput.length > 1 && (
                <select value={choices.audioDeviceId} onChange={(e) => pick("audioDeviceId", e.target.value)} aria-label="Microphone">
                  <option value="">Default microphone</option>
                  {devices.audioinput.map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Microphone ${i + 1}`}
                    </option>
                  ))}
                </select>
              )}
              {!micProblem && !checking && (
                <div className="tct-prejoin-meter" aria-label="Microphone level">
                  <div style={{ width: `${Math.round(level * 100)}%` }} />
                </div>
              )}
              {micOk && needsClick ? (
                <span className="tct-prejoin-status">Click anywhere on this page, then say something to test.</span>
              ) : micOk && !heard ? (
                <span className="tct-prejoin-status">Say something – the bar should move.</span>
              ) : (
                status(micOk, micProblem, "Microphone is working – we can hear you")
              )}
            </section>

            <section>
              <div className="tct-prejoin-row">
                <strong>Speaker</strong>
                <button type="button" className="secondary" onClick={testSpeaker}>
                  🔊 Test speaker
                </button>
              </div>
              {canPickSpeaker && devices.audiooutput.length > 1 && (
                <select value={choices.outputDeviceId} onChange={(e) => pick("outputDeviceId", e.target.value)} aria-label="Speaker">
                  <option value="">Default speaker</option>
                  {devices.audiooutput.map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Speaker ${i + 1}`}
                    </option>
                  ))}
                </select>
              )}
              {speakerNote && <span className="tct-prejoin-status">{speakerNote}</span>}
            </section>
          </div>
        </div>

        <div className="tct-prejoin-actions">
          {(camProblem || micProblem) && (
            <button type="button" className="secondary" onClick={checkAll} disabled={checking}>
              Check again
            </button>
          )}
          {onCancel && (
            <button type="button" className="secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="button" className="primary" onClick={join} disabled={checking}>
            {isHost ? "Start class" : "Join class"}
          </button>
        </div>
        {(camProblem || micProblem) && (
          <p className="tct-prejoin-foot">You can still join and fix this later from the buttons at the bottom of the class.</p>
        )}
      </div>
    </div>
  );
}
