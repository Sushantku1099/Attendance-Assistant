# Attendance Assistant Notifier

This is a minimal standalone Phone Push System for the Attendance Assistant. It consists of a Progressive Web App (PWA) receiver and a Cloudflare Worker backend.

## Project Structure
- `worker/` - Cloudflare Worker backend (Hono + Web Push + KV)
- `pwa/` - Progressive Web App frontend (HTML/JS/CSS + Service Worker)

## 1. Initial Setup

First, install dependencies in the `worker` directory:
```bash
cd worker
npm install
```

## 2. Existing VAPID configuration

Keep the existing Cloudflare secrets: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, and `APP_AUTH_TOKEN`. Do not generate another key pair to fix reconnect issues. Never place private credentials in the PWA or log their values.

## 3. Public configuration

The PWA fetches the current public key from the Worker at `/api/v1/config` on startup and reconnect. No public key is hardcoded in the PWA. The endpoint returns only `vapidPublicKey` with `Cache-Control: no-store`.

## 5. Start Worker Locally

Start the Cloudflare Worker locally:
```bash
cd worker
npx wrangler dev
```
By default, this runs on `http://localhost:8787`.

## 6. Start PWA Locally

Serve the PWA directory. You can use any static server, e.g.:
```bash
npx serve pwa
```
*Note: To test on a real phone, you must serve the PWA over HTTPS, or access it via `localhost` (e.g., using Chrome remote debugging port forwarding, or tools like `ngrok`/`localtunnel`).*

## 7. Reconnect and verify delivery

Open the installed phone PWA at https://attendance-notifier-pwa.sushant1892004.workers.dev and reload it. Select Reconnect Device (or Enable Notifications if the old key is detected). This unsubscribes the old push subscription, fetches `/api/v1/config` without caching, creates and registers a new subscription under the existing deviceId, and generates a fresh pairing code. Enter that code in the extension and send its test notification. Confirm the phone actually displays it; HTTP 200 alone is not proof of delivery.

The PWA displays SHA-256 of the decoded public-key bytes. Compare that with the same hash of the Worker config key. Never print private keys or tokens.

## 8. Separate deployments

From `attendance-notifier/worker`, run `npm run deploy` (explicitly uses `wrangler.toml`). From `attendance-notifier`, run `./worker/node_modules/.bin/wrangler deploy --config wrangler.pwa.jsonc` for the PWA. These target distinct Workers: `attendance-notifier` and `attendance-notifier-pwa`. Never deploy assets over the API Worker. Required secret names are declared to fail deployment if bindings are missing; existing values are inherited.

Run root `npm test` and `npm run build`, then `npx vitest run` in the Worker directory. Verify `/api/v1/health` and `/api/v1/config` after deploying. No key generation or secret replacement is needed.
