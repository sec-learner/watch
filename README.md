<img src="web/public/icon.svg" width="72" alt="">

# equzex watch

Watch videos in sync with friends, with chat and voice/video calls built in.
One server, a web app and a native Android app.

**Rooms**: temporary or permanent, public, unlisted or password protected, with roles and permissions, a description, invites for one person and a private list of saved rooms.
**Playback**: YouTube, public Google Drive, Dropbox and Archive.org videos, Vimeo, PeerTube, HLS, DASH, direct links and your own uploads, with subtitles, speed, queue with start times, voting, loop, DJ mode and SponsorBlock with a choice of parts.

Browsers get Google Drive videos through this server, because Drive refuses players on other websites, so those use the server's bandwidth. The Android app reads Drive directly. Uploads in other formats (MKV, AVI, WMV, FLV, 3GP, MPG, TS and more) are converted by ffmpeg, and can be watched while that is still running. With several languages in a file, everyone picks their own. Modern video is copied without loss, old kinds such as Xvid and WMV are encoded again, which is slow on a small server. The Docker image contains the ffmpeg package of Alpine Linux, which has its own license (GPL).

MEGA files are encrypted and cannot be played; use Upload for them.
**Uploads**: pause and resume, go on while you look around, a link to copy when they are done. What a guest made moves into the account at sign-in.
**For each person**: chat over the video, message sounds, louder video, theater view, themes and colors, YouTube captions.
**Together**: chat with replies, clickable times, reactions, a "Ready?" check with countdown, screen sharing, and voice and video calls with push to talk, a volume for each person and a video that gets quieter while someone talks.
**Android**: native Kotlin app with picture-in-picture, share-to-room calls and uploads that go on in the background, and a notice when a new version is out.
**Server**: a backup of the database every day, and password reset by email.

| Folder | What is in it |
| --- | --- |
| `server/` | Node server: API, rooms, uploads, SQLite database |
| `web/` | Web app (Preact) |
| `shared/` | Messages that server and web app exchange |
| `android/` | Android app (Kotlin, Compose) |
| `e2e/` | Test with two real browsers |

## Run it

```bash
npm ci && npm run build && npm start
```

Then open http://localhost:8080. Needs Node 22.18 or newer. Settings are listed in [.env.example](.env.example).

Checks: `npm run typecheck`, `npm test`, `node e2e/room.mjs`, `node e2e/private.mjs`, `node e2e/extras.mjs`, `node e2e/languages.mjs` (needs ffmpeg).
Android: `cd android && ./gradlew testDebugUnitTest assembleDebug`.

Deploying, signing the APK and daily git commands: [docs/SETUP.md](docs/SETUP.md) (Hinglish).

## License

Copyright (c) 2026 Equzex. All rights reserved. The code is public to read, but it is **not** open source:
copying, reusing or hosting it, commercially or not, needs written permission. See [LICENSE](LICENSE).
Third-party libraries keep their own licenses.

YouTube and Vimeo videos play in their official players. equzex is not affiliated with either.
