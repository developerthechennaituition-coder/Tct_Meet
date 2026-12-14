from faster_whisper import WhisperModel

print("Loading Whisper model...")
model = WhisperModel("base", device="cpu", compute_type="int8")

print("Transcribing audio...")
segments, info = model.transcribe("test.wav")

print("\nTranscription:")
for segment in segments:
    print(segment.text)

print("\nWhisper transcription test completed.")
