# YouTube Downloader

A responsive React app for downloading videos you own or are authorized to save.

## Run locally

```sh
npm install
npm run dev
```

Installing the dependencies downloads the local yt-dlp and FFmpeg binaries; no separate system installation or PATH setup is needed. yt-dlp uses the app's Node.js runtime for YouTube JavaScript challenge solving, so a separate Deno install is not required. The Vite dev server includes a local download API with live progress updates. Search YouTube by keyword or paste a video link to save one file or clip a time range; playlist links let you download individual videos or save the full playlist as a ZIP named after the playlist. Unavailable playlist videos are skipped, and the app reports when the ZIP may be incomplete. Video links also let you save the thumbnail as a JPEG. MP4 requests select a stream at or below the chosen video resolution; MP3 audio can be encoded at 128, 192, 256, or 320 kbps.

## Deploy to GitHub Pages

GitHub Pages hosts only the frontend. The API runs separately on Render; `render.yaml` defines the service and restricts browser access to this site's origin. If you use a custom Pages domain, update `ALLOWED_ORIGINS` in the Render service to match it.

1. In Render, create a Blueprint from this repository and deploy the `youtube-downloader-api` web service. Its default URL is `https://youtube-downloader-api.onrender.com`.
2. Run `npm run deploy` to build the frontend and publish it to GitHub Pages. The frontend uses the default Render URL automatically.

The existing `deploy` script publishes to the `gh-pages` branch; configure GitHub Pages to serve that branch from its root. If Render assigns a different URL, set `VITE_API_BASE_URL` before running `npm run deploy` (in PowerShell: `$env:VITE_API_BASE_URL = 'https://your-service.onrender.com'`).

For local development, leave `VITE_API_BASE_URL` unset and run `npm run dev`; Vite serves the API locally. Render's free service may take a short time to wake after inactivity. The API is public and CORS origin restrictions are not authentication, so only deploy it if you accept the service's resource usage. Use the downloader only for content you own or have permission to save, and follow applicable platform terms and laws.
