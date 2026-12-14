from flask import Flask, request, jsonify
from faster_whisper import WhisperModel
from flask_cors import CORS
import os
import tempfile

app = Flask(__name__)

CORS(app, resources={
    r"/*": {
        "origins": [
            "http://localhost:8090",
            "http://127.0.0.1:8090"
        ]
    }
})

print("Loading Whisper model...")
model = WhisperModel("base", device="cpu", compute_type="int8")
print("Whisper model loaded.")

@app.get("/health")
def health():
    return {"status": "ok", "service": "TCT Meet Whisper"}

@app.post("/transcribe")
def transcribe():
    if "audio" not in request.files:
        return jsonify({"error": "Audio file is required"}), 400

    audio = request.files["audio"]
    temp_path = None

    try:
        suffix = os.path.splitext(audio.filename or "audio.wav")[1] or ".wav"

        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp:
            temp_path = temp.name
            audio.save(temp_path)

        segments, info = model.transcribe(
    temp_path,
    language="en",
    beam_size=1
)
        text = " ".join(segment.text.strip() for segment in segments).strip()

        return jsonify({
            "text": text,
            "language": info.language
        })
    except Exception as error:
        app.logger.exception("Transcription failed")
        return jsonify({"error": "Transcription failed"}), 500
    finally:
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5001, debug=False)
