# Review and change log

## Changes applied

- Aligned Prisma's datasource provider with PostgreSQL and added a local PostgreSQL service to Compose, matching the production database engine described for this project.
- Kept database data and uploaded meeting files in separate persistent Docker volumes.
- Routed `/api/` through the client Nginx container to the backend, avoiding a browser-baked `localhost:4000` API URL in the Docker-built frontend.
- Added a Vite development proxy for `/api` when running the frontend with `npm run dev`.
- Fixed the duplicate `/meet/:id/whiteboard` route; the actual Whiteboard component is now the single route.
- Fixed a host-authorization issue where a host could update a registered-user join request belonging to a different meeting if its request ID was known.
- Rechecked room lock state when approved registered users and guests request their LiveKit token.
- Made unsupported moderation actions return an explicit error instead of a false success response.
- Removed uploaded files when an upload is rejected because the meeting does not exist or the user is not an approved participant.
- Centralized public LiveKit URL selection and supported the existing `LIVEKIT_URL` environment variable as a fallback.
- Required a configured JWT secret and removed the code's built-in default admin credentials. Admin bootstrap now requires explicit `ADMIN_EMAIL` and `ADMIN_PASSWORD` values.
- Corrected setup documentation and removed the duplicate whiteboard route.

## Checks completed

- Node syntax check passed for `server/src/server.js`, `client/src/api.js`, and `client/vite.config.js`.
- Parsed all 13 frontend JavaScript/JSX files successfully.
- Verified all relative frontend imports resolve.
- Parsed Compose YAML and package JSON successfully.

## Checks not completed here

- A full Vite production build and live Docker integration tests could not be completed in this environment: the ZIP's installed dependencies are for a different operating system, the Linux Rollup optional binary is absent, and dependency installation did not complete. Run `docker compose up --build` on your computer to perform a clean build with platform-correct dependencies.
- LiveKit camera/microphone, public WSS/TLS, email delivery, and production database compatibility still require testing against the actual services.

## Important database note

The local Compose stack now uses PostgreSQL, matching the production provider. It creates a **new local PostgreSQL volume**; it does not import data from a previous SQLite database/volume. The previous SQLite volume is not deleted by these source changes, but existing local users and meetings will not appear in the new PostgreSQL database unless you migrate them.

## Secrets

The real `.env`, `.git` history, `node_modules`, build output, and local test recording are intentionally excluded from the corrected ZIP. Copy `.env.example` to `.env`, then set a unique JWT secret and a strong admin password. Do not deploy the local development LiveKit credentials to production. Before production deployment, back up the production database and review the production Compose/reverse-proxy configuration; no verified production-specific Compose file was included in the uploaded ZIP.
