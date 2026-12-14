#!/usr/bin/env bash
# TCT Meet load test (2026-12-12): how much CPU / memory does LiveKit need per 1-to-1 class?
#
#   tools/loadtest.sh <classes> [seconds] [quality]
#     classes  number of 1-to-1 classes at the same time (each: 2 people sending camera + microphone, 2 receiving –
#              a little MORE forwarding than a real class, so the result is on the safe side)
#     seconds  how long (default 60)
#     quality  video: low / medium / high (default medium – what a class usually sends)
#
# Run it on the server, from the TCTMeet folder, while no real class is on. It reads LIVEKIT_API_KEY / _SECRET from .env,
# starts the simulated people with LiveKit's own load tester (livekit/livekit-cli, inside LiveKit's network) and samples
# `docker stats` of the livekit container every 5 s. Prints average / peak CPU (100% = one core) and memory.
# The simulated people also use CPU – on a small server run the tester from another machine (see docs/CAPACITY.md).
set -euo pipefail
CLASSES="${1:-1}"
SECONDS_TO_RUN="${2:-60}"
QUALITY="${3:-medium}"
cd "$(dirname "$0")/.."
KEY="$(grep '^LIVEKIT_API_KEY=' .env | cut -d= -f2-)"
SECRET="$(grep '^LIVEKIT_API_SECRET=' .env | cut -d= -f2-)"
[ -n "$KEY" ] && [ -n "$SECRET" ] || { echo "LIVEKIT_API_KEY / LIVEKIT_API_SECRET missing in .env"; exit 1; }

echo "Load test: $CLASSES class(es) x 2 people, $QUALITY video, ${SECONDS_TO_RUN}s"
PIDS=()
for i in $(seq 1 "$CLASSES"); do
  MSYS_NO_PATHCONV=1 docker run --rm --network container:livekit \
    -e LIVEKIT_URL=ws://localhost:7880 -e LIVEKIT_API_KEY="$KEY" -e LIVEKIT_API_SECRET="$SECRET" \
    livekit/livekit-cli:latest perf load-test --legacy-auth --room "loadtest-$i" \
    --video-publishers 2 --audio-publishers 2 --subscribers 2 --video-resolution "$QUALITY" \
    --duration "${SECONDS_TO_RUN}s" --num-per-second 2 > "/tmp/tct-loadtest-$i.log" 2>&1 &
  PIDS+=($!)
done

sleep 15 # let everyone connect
SAMPLES=$(( (SECONDS_TO_RUN - 20) / 5 ))
[ "$SAMPLES" -lt 1 ] && SAMPLES=1
CPU_SUM=0; CPU_MAX=0; MEM_MAX=0
for _ in $(seq 1 "$SAMPLES"); do
  LINE="$(docker stats --no-stream --format '{{.CPUPerc}} {{.MemUsage}}' livekit)"
  CPU="$(echo "$LINE" | awk '{gsub("%","",$1); print $1}')"
  MEM="$(echo "$LINE" | awk '{print $2}')"
  MEM_MB="$(echo "$MEM" | awk '/GiB/ {gsub("GiB",""); print $1*1024; next} /MiB/ {gsub("MiB",""); print $1; next} {print 0}')"
  CPU_SUM="$(awk -v a="$CPU_SUM" -v b="$CPU" 'BEGIN {print a+b}')"
  CPU_MAX="$(awk -v a="$CPU_MAX" -v b="$CPU" 'BEGIN {print (b>a)?b:a}')"
  MEM_MAX="$(awk -v a="$MEM_MAX" -v b="$MEM_MB" 'BEGIN {print (b>a)?b:a}')"
  sleep 5
done
wait "${PIDS[@]}" 2>/dev/null || true
AVG="$(awk -v a="$CPU_SUM" -v n="$SAMPLES" 'BEGIN {printf "%.0f", a/n}')"
echo "RESULT classes=$CLASSES quality=$QUALITY livekit_cpu_avg=${AVG}% livekit_cpu_peak=${CPU_MAX}% livekit_mem_peak=${MEM_MAX}MB (100% = 1 core)"
grep -h -i -E "error|failed" /tmp/tct-loadtest-*.log | sort | uniq -c | head -5 || true
