# PlayON Remote Worker (Stage 5)

## Requirements
- Cloudflare account with Workers and Durable Objects available.
- Node.js and Wrangler CLI (`npm install -g wrangler`).

## Deploy
1. Open a terminal in the `worker` folder.
2. Run `npx wrangler login`.
3. Run `npx wrangler deploy`.
4. Copy the deployed URL, e.g. `https://playon-remote.<account>.workers.dev`.
5. In PlayON, press **Create Remote Room** and paste the Worker URL when asked. The URL is saved locally in that browser.
6. Open `remote.html` on your phone, enter the same Worker URL, Room ID and 8-digit pairing code shown by PlayON, then Connect.

## Hosting
Upload `index.html`, `style.css`, `script.js`, and `remote.html` to the same static hosting origin (Cloudflare Pages / GitHub Pages / Netlify). The Worker is deployed separately from the static files.

## Security notes
- Room IDs and host/remote bearer tokens are generated with Web Crypto random values.
- Pairing codes are 8 digits, stored only as SHA-256 hashes, expire after 10 minutes, and lock pairing briefly after repeated failures.
- One remote controller can pair with a room at a time.
- The host and remote use role-specific tokens over WebSocket. Tokens are stored in browser localStorage; do not share or publish them.
- Close the room in PlayON to disconnect the host socket. The room expires automatically after 10 minutes.
- This is a basic private-room control channel, not an identity system. Do not expose pairing codes publicly.

## Notes
- The controller must remain open while in use. Commands are relayed only while both devices are online.
- The Worker uses Durable Objects and WebSocket; no periodic polling/background socket is opened until the user creates a room or pairs a remote.
