# TCT Meet – server capacity

Measured 12 December 2026 on the development PC (8-core desktop CPU, Docker Desktop) with `tools/loadtest.sh`.
Each simulated class = 2 people sending camera (medium quality, simulcast) + microphone, and 2 people receiving.
That is a little more forwarding than a real 1-to-1 class, so real classes should need less than this.

| Classes at the same time | LiveKit CPU (100% = 1 core) | LiveKit memory |
|---|---|---|
| 1  | ~11% (peak 14%) | ~140 MB |
| 10 | ~47% (peak 53%) | ~180 MB |
| 20 | ~70% (peak 77%) | ~330 MB |

One **recording** (egress, 720p MP4): about **1 core** on average (peaks ~2) and **up to ~1.9 GB memory** while it runs.

## What this means for the live server (3 cores, 7.9 GB RAM, ~70% already used by the LMS)

- Server cores are usually slower than a desktop's: count about 1.5× the CPU above.
- **Classes:** about 20 classes at once would use ~1–1.2 cores. With the LMS on the same machine, plan for **at most
  20–25 classes at the same time** on today's server. Watch the "TCT Meet now" line on Classroom → Live Classes
  (load % and free memory).
- **Recording:** each recording needs ~1 core and ~2 GB. With ~2.4 GB free, today's server can record **one class at a
  time at most** – keep the Super Admin switch on **Off** (or **Tutor**, for an occasional recording) until the upgrade.
  "Every class" (Auto) needs the upgraded server, or a separate recording machine.
- **After the planned upgrade (32 cores, 64 GB):** classes are no longer the limit (hundreds at once); recordings about
  one per core and per 2 GB, i.e. ~20 at once while keeping room for the LMS.

## How to measure on the server

From the `TCTMeet` folder, when no real class is on:

```bash
bash tools/loadtest.sh 5 60 medium     # 5 classes for 60 s
bash tools/loadtest.sh 20 60 medium
```

It prints `RESULT ... livekit_cpu_avg=..% livekit_cpu_peak=..% livekit_mem_peak=..MB`. The simulated people run on the
same machine and use CPU too; on a small server prefer running the tester from another computer
(`lk perf load-test --url wss://meet.lmsdesk.in/livekit/ ...`) and reading `docker stats livekit` on the server.

To test recording load: switch recording to **Tutor**, open a test class with two devices, press Record and read
`docker stats tct-meet-egress`.

## Settings that matter

- `livekit.yaml` → `rtc.node_ip` must be the server's public IP on the live server (127.0.0.1 is for this PC only).
- Recording service: `docker compose --profile recording up -d` (only when recording is wanted); it runs inside
  LiveKit's network (`network_mode: service:livekit`) and needs `chrome_flags` from `egress.yaml.example`.
- Recordings are deleted after `RECORDING_KEEP_DAYS` (30) days; they live in the `tctmeet_recordings` Docker volume.
