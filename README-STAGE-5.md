# PlayON 2.0 · Stage 5

## Files
- `index.html`, `style.css`, `script.js`: existing Stage 4 app extended with per-channel multi-server management and fallback.
- `remote.html`: phone remote interface.
- `worker/src/index.js`: Cloudflare Worker and Durable Object WebSocket relay.
- `worker/wrangler.toml`: Worker + Durable Object configuration.
- `worker/README.md`: deployment instructions.

## Existing data preservation
Stage 4 playlist data remains in `playon2_playlists_v1`; favorites remain in `playon2_favorite_channels_v1`. Stage 5 adds `playon2_channel_servers_v1` and does not clear or rewrite the existing keys. Existing channels with no server configuration automatically use their original playlist URL as the Main Server. This is a non-destructive migration-on-use.

## Server management
Open a playlist, then use the ⋯ button on a channel card or **Manage channel servers** in the player. The first saved source is Main by default; additional sources are Backups. Set any server as Main. On playback failure, PlayON advances to untried servers and starts a fresh session. Every channel selection resets fallback order to that channel's Main Server.

## Remote control
Deploy the Worker from `worker/`, then use **Create Remote Room** in PlayON. Pair `remote.html` using the room ID and 8-digit code. Remote commands work while both devices are connected. Fullscreen remains subject to browser user-activation rules; tap fullscreen once on the TV/PC to grant browser permission where required.

## Verification
The project is statically checked for JavaScript syntax, HTML parsing, Worker syntax, and ZIP contents. Actual live stream playback, multi-device WebSocket pairing, Cloudflare deployment, and device-specific browser behavior require deployment and real devices; they are not claimed as tested here.
