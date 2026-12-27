# YouTube Downloader

A responsive React app for downloading videos you own or are authorized to save.

## Run locally

```sh
npm install
npm run dev
```

Installing the dependencies downloads the local yt-dlp and FFmpeg binaries; no separate system installation or PATH setup is needed. yt-dlp uses the app's Node.js runtime for YouTube JavaScript challenge solving, so a separate Deno install is not required. The Vite dev server includes a local download API with live progress updates. Search YouTube by keyword or paste a video link to save one file or clip a time range; playlist links let you download individual videos or save the full playlist as a ZIP named after the playlist. Unavailable playlist videos are skipped, and the app reports when the ZIP may be incomplete. Video links also let you save the thumbnail as a JPEG. MP4 requests select a stream at or below the chosen video resolution; MP3 audio can be encoded at 128, 192, 256, or 320 kbps.

Use the downloader only for content you own or have permission to save, and follow applicable platform terms and laws. The download API is intended for local development, not direct exposure to the public internet.
