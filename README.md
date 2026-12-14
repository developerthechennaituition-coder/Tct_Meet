# TCT Meet

An Online Teaching meeting platform.

## Features
- Registration, login, logout, dashboard and admin panel
- Instant and scheduled meetings with shareable links
- Registered-user and guest waiting rooms with host approval
- Video, microphone, camera, screen sharing, chat and reactions
- Whiteboard, captions UI, meeting file sharing and optional SMTP invitations
- No attendance or participant-duration tracking

## Requirements
- Docker Desktop with Docker Compose
- A browser with camera/microphone permissions

## Local setup

1. Copy `.env.example` to `.env`.
2. Set a unique `JWT_SECRET`, `ADMIN_EMAIL`, and strong `ADMIN_PASSWORD` in `.env`.
3. Start the application:

   ```bash
   docker compose up --build
   ```

4. Open `http://localhost:8090`.

The Compose stack starts PostgreSQL, the local development LiveKit server, the API, and the web client. PostgreSQL data and uploaded meeting files are stored in Docker named volumes.

The local LiveKit endpoint is `ws://localhost:7880`. For production, configure `LIVEKIT_PUBLIC_URL` to a browser-reachable TLS-backed `wss://` endpoint and configure the LiveKit reverse proxy/firewall separately. Do not expose the local development LiveKit API key/secret in production.

## Production deployment notes

- Use strong, unique secrets and a managed/secured PostgreSQL configuration.
- Back up the production database before applying schema changes.
- Review the production Compose file and reverse-proxy configuration before deployment; this ZIP does not include a verified production-specific Compose file.
- Ensure the client can reach the API through same-origin `/api` proxying and the API returns the correct public `wss://` LiveKit URL.
- Do not commit `.env`, database files, or secrets.

The application does not track participant join/leave times, meeting duration, or attendance reports.
