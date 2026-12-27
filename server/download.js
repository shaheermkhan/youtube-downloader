import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import ffmpegPath from 'ffmpeg-static'
import youtubeDl from 'youtube-dl-exec'
import yazl from 'yazl'

const formats = {
  mp4: { extension: 'mp4', contentType: 'video/mp4' },
  mp3: { extension: 'mp3', contentType: 'audio/mpeg' },
}
const qualities = { '2160p': 2160, '1080p': 1080, '720p': 720, '480p': 480, '360p': 360 }
const audioQualities = { '128': '128K', '192': '192K', '256': '256K', '320': '320K' }
const playlistPageSize = 40
const searchResultLimit = 10
const maxBodySize = 16 * 1024
const metadataTimeout = 60_000
const processTimeout = 4 * 60 * 60 * 1000
const jobLifetime = 30 * 60 * 1000
const maxConcurrentDownloads = 2
const ytDlpPath = youtubeDl.constants.YOUTUBE_DL_PATH
const jobs = new Map()

class DownloadError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

function sendError(response, status, message) {
  if (response.headersSent) {
    response.destroy()
    return
  }
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
  response.end(message)
}

function sanitizeFileTitle(title, fallback) {
  const cleanedTitle = Array.from(String(title || fallback), (character) =>
    /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32 ? '_' : character)
    .join('')
    .replace(/[. ]+$/g, '')
    .slice(0, 180)
    .replace(/[. ]+$/g, '')
    .trim()
  const safeTitle = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleanedTitle)
    ? `_${cleanedTitle}`
    : cleanedTitle || fallback
  return safeTitle
}

function createContentDisposition(fileName) {
  const asciiFileName = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encodedFileName = encodeURIComponent(fileName).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodedFileName}`
}

async function readRequestBody(request) {
  const chunks = []
  let size = 0

  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBodySize) throw new DownloadError('Request body is too large.', 413)
    chunks.push(chunk)
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new DownloadError('Send a valid JSON request body.', 400)
  }
}

function parseYoutubeLink(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }

  if (!['https:', 'http:'].includes(url.protocol)) return null
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (!['youtu.be', 'youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(host)) return null

  const playlistId = url.searchParams.get('list')
  if (playlistId && /^[\w-]{2,100}$/.test(playlistId)) {
    return { type: 'playlist', id: playlistId, url: url.toString() }
  }

  let videoId = null
  if (host === 'youtu.be') {
    videoId = url.pathname.split('/').filter(Boolean)[0]
  } else if (url.pathname === '/watch') {
    videoId = url.searchParams.get('v')
  } else {
    videoId = url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1] ?? null
  }

  return videoId && /^[\w-]{11}$/.test(videoId)
    ? { type: 'video', id: videoId, url: url.toString() }
    : null
}

function getMediaType(job) {
  return job.format === 'mp3' ? 'audio' : 'video'
}

function updateJobFromLine(job, line) {
  const itemMatch = line.match(/__CLIPWISE_ITEM__(\d+)\/(\d+)/)
  if (itemMatch) {
    job.currentItem = Number(itemMatch[1])
    job.totalItems = Number(itemMatch[2])
    job.message = job.type === 'playlist'
      ? `Downloading item ${job.currentItem} of ${job.totalItems}…`
      : `Downloading ${getMediaType(job)}…`
  } else if (line.startsWith('__CLIPWISE_ITEM__')) {
    job.message = `Preparing ${getMediaType(job)}…`
  }

  const progressMatch = line.match(/__CLIPWISE_PROGRESS__([\d.]+)/)
  if (!progressMatch) return

  const itemPercent = Number(progressMatch[1])
  if (!Number.isFinite(itemPercent)) return

  let overallPercent = itemPercent
  if (job.type === 'playlist') {
    const item = job.currentItem || 1
    overallPercent = job.totalItems
      ? ((item - 1 + itemPercent / 100) / job.totalItems) * 85
      : Math.min(84, (item - 1) * 2 + itemPercent * 0.02)
    job.message = job.totalItems
      ? `Downloading item ${item} of ${job.totalItems} — ${Math.floor(itemPercent)}%`
      : `Downloading playlist item ${item} — ${Math.floor(itemPercent)}%`
  } else {
    overallPercent *= 0.85
    job.message = `Downloading ${getMediaType(job)} — ${Math.floor(itemPercent)}%`
  }
  job.progress = Math.max(job.progress, Math.min(85, overallPercent))
}

function captureOutput(job, streamName, chunk) {
  const bufferName = `${streamName}Buffer`
  const lines = `${job[bufferName]}${chunk.toString()}`.split(/\r?\n/)
  job[bufferName] = lines.pop() ?? ''
  lines.forEach((line) => {
    if (line.startsWith('ERROR: ')) job.lastYtDlpError = line
    const hiddenVideos = line.match(/\b(\d+) unavailable videos? are hidden\b/i)
    const unavailableVideo = /^ERROR: \[youtube\]\s+[\w-]{11}:/i.test(line)
    const failedDownload = /^ERROR: \[download\].*Giving up after \d+ retries/i.test(line)
    if (job.type === 'playlist' && (hiddenVideos || unavailableVideo || failedDownload)) {
      job.skippedItems = true
    }
    updateJobFromLine(job, line)
  })
}

function runYtDlp(job, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ytDlpPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      child.kill()
    }, processTimeout)

    child.stdout.on('data', (chunk) => captureOutput(job, 'stdout', chunk))
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-8000)
      captureOutput(job, 'stderr', chunk)
    })

    child.once('error', (error) => {
      clearTimeout(timeout)
      if (error.code === 'ENOENT') {
        reject(new DownloadError('The bundled yt-dlp binary is missing. Run npm install and restart the app.', 503))
      } else {
        reject(error)
      }
    })

    child.once('close', (code) => {
      clearTimeout(timeout)
      if (timedOut) {
        reject(new DownloadError('The download timed out.', 504))
      } else if (code !== 0) {
        reject(new DownloadError(stderr.trim() || 'yt-dlp could not process this video.', 502))
      } else {
        resolve()
      }
    })
  })
}

async function createPlaylistArchive(job, files) {
  const archivePath = join(job.directory, 'playlist.zip')
  const fileSizes = await Promise.all(files.map(async (file) => (await stat(file)).size))
  const expectedBytes = fileSizes.reduce((total, size) => total + size, 0) + files.length * 256 + 22
  const zipfile = new yazl.ZipFile()
  let writtenBytes = 0

  files.forEach((file) => zipfile.addFile(file, basename(file), { compress: false }))
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      writtenBytes += chunk.length
      job.progress = Math.min(94, 85 + (writtenBytes / expectedBytes) * 9)
      callback(null, chunk)
    },
  })
  const finished = pipeline(zipfile.outputStream, meter, createWriteStream(archivePath))
  zipfile.end()
  await finished

  return archivePath
}

async function removeJobFiles(job) {
  const directory = job.directory
  job.directory = null
  if (directory) await rm(directory, { recursive: true, force: true })
}

async function cleanupJob(job) {
  clearTimeout(job.expiration)
  await removeJobFiles(job)
  jobs.delete(job.id)
}

function scheduleCleanup(job) {
  job.expiration = setTimeout(() => {
    cleanupJob(job).catch((error) => console.error('Could not remove temporary download files:', error))
  }, jobLifetime)
  job.expiration.unref?.()
}

async function processDownload(job) {
  try {
    if (!ffmpegPath) throw new DownloadError('FFmpeg is unavailable for this platform.', 503)
    job.directory = await mkdtemp(join(tmpdir(), 'youtube-downloader-'))
    job.message = `Preparing ${getMediaType(job)}…`
    const outputTemplate = job.type === 'playlist'
      ? join(job.directory, '%(playlist_index)03d - %(title).160B.%(ext)s')
      : join(job.directory, `video.%(ext)s`)
    const formatOptions = job.format === 'mp3'
      ? ['--format', 'bestaudio/best', '--extract-audio', '--audio-format', 'mp3', '--audio-quality', audioQualities[job.audioQuality]]
      : [
          '--format',
          `bv*[height<=${qualities[job.quality]}]+ba/b[height<=${qualities[job.quality]}]`,
          '--merge-output-format',
          'mp4',
          '--remux-video',
          'mp4',
        ]

    await runYtDlp(job, [
      '--yes-playlist',
      ...(job.type === 'playlist' ? ['--ignore-errors'] : []),
      '--js-runtimes',
      'node',
      '--newline',
      '--progress',
      '--progress-template',
      'download:__CLIPWISE_PROGRESS__%(progress._percent)s',
      '--print',
      'before_dl:__CLIPWISE_ITEM__%(playlist_index)s/%(playlist_count)s',
      '--ffmpeg-location',
      ffmpegPath,
      '--windows-filenames',
      '--output',
      outputTemplate,
      ...(job.clip
        ? ['--download-sections', `*${job.clip.start}-${job.clip.end}`, '--force-keyframes-at-cuts']
        : []),
      ...formatOptions,
      job.url,
    ])

    const extension = formats[job.format].extension
    const files = (await readdir(job.directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(`.${extension}`))
      .map((entry) => join(job.directory, entry.name))
      .sort()
    if (files.length === 0) {
      throw new DownloadError(
        job.type === 'playlist'
          ? job.lastYtDlpError || 'No videos in this playlist could be downloaded. Check your connection and that they are publicly available.'
          : 'yt-dlp did not produce any files in the selected format.',
        502,
      )
    }

    if (job.type === 'playlist') {
      job.progress = 85
      job.message = `Bundling ${files.length} videos into a ZIP…`
      job.resultPath = await createPlaylistArchive(job, files)
      job.fileName = `${sanitizeFileTitle(job.title, job.sourceId)}.zip`
      job.contentType = 'application/zip'
    } else {
      job.resultPath = files[0]
      job.fileName = `youtube-video-${job.sourceId}.${extension}`
      job.contentType = formats[job.format].contentType
    }

    job.progress = 95
    job.status = 'ready'
    job.message = job.skippedItems
      ? 'Ready to save — some playlist videos were skipped'
      : 'Ready to save'
  } catch (error) {
    if (!(error instanceof DownloadError)) console.error('Local download service failed:', error)
    job.status = 'failed'
    job.error = error instanceof Error ? error.message : 'The download failed unexpectedly.'
    try {
      await removeJobFiles(job)
    } catch (cleanupError) {
      console.error('Could not remove failed download files:', cleanupError)
    }
  }
  scheduleCleanup(job)
}

async function createDownloadJob(request, response) {
  const body = await readRequestBody(request)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DownloadError('Send a JSON object with the URL, format, and quality.', 400)
  }
  const link = typeof body.url === 'string' ? parseYoutubeLink(body.url) : null
  if (!link) throw new DownloadError('Provide a valid YouTube video or playlist URL.', 400)
  if (!Object.hasOwn(formats, body.format)) throw new DownloadError('Choose MP4 or MP3 format.', 400)
  if (body.title !== undefined && typeof body.title !== 'string') {
    throw new DownloadError('The playlist title must be text.', 400)
  }
  if (body.format === 'mp4' && !Object.hasOwn(qualities, body.quality)) {
    throw new DownloadError('Choose a supported video quality.', 400)
  }
  if (body.format === 'mp3' && !Object.hasOwn(audioQualities, body.audioQuality)) {
    throw new DownloadError('Choose a supported MP3 bitrate.', 400)
  }
  if ([...jobs.values()].filter((job) => job.status === 'downloading').length >= maxConcurrentDownloads) {
    throw new DownloadError('The download service is busy. Try again in a few minutes.', 429)
  }

  let clip = null
  if (body.clip !== undefined) {
    if (link.type !== 'video' || !body.clip || typeof body.clip !== 'object' || Array.isArray(body.clip)) {
      throw new DownloadError('Clipping is only supported for a single video.', 400)
    }
    const { start, end } = body.clip
    if (!Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start) {
      throw new DownloadError('Enter a valid clip start and end time.', 400)
    }
    clip = { start, end }
  }

  const job = {
    id: randomUUID(),
    sourceId: link.id,
    title: link.type === 'playlist' ? body.title : '',
    type: link.type,
    url: link.url,
    format: body.format,
    quality: body.quality,
    audioQuality: body.audioQuality,
    clip,
    status: 'downloading',
    progress: 0,
    skippedItems: false,
    message: 'Starting download…',
  }
  jobs.set(job.id, job)
  sendJson(response, 202, { jobId: job.id })
  processDownload(job)
}

async function serveJobFile(job, response) {
  if (job.status !== 'ready') {
    sendError(response, 409, 'The download is not ready yet.')
    return
  }

  try {
    const fileInfo = await stat(job.resultPath)
    response.writeHead(200, {
      'Content-Type': job.contentType,
      'Content-Length': fileInfo.size,
      'Content-Disposition': createContentDisposition(job.fileName),
      'Cache-Control': 'no-store',
    })
    await pipeline(createReadStream(job.resultPath), response)
  } finally {
    await cleanupJob(job)
  }
}

async function serveThumbnail(videoId, response) {
  const thumbnailResponse = await fetch(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (!thumbnailResponse.ok) {
    throw new DownloadError('YouTube did not return a thumbnail for this video.', 502)
  }

  const contentType = thumbnailResponse.headers.get('content-type')?.split(';')[0]
  if (!thumbnailResponse.body || contentType !== 'image/jpeg') {
    throw new DownloadError('YouTube returned an unsupported thumbnail response.', 502)
  }

  const headers = {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="youtube-thumbnail-${videoId}.jpg"`,
    'Cache-Control': 'no-store',
  }
  const contentLength = thumbnailResponse.headers.get('content-length')
  if (contentLength) headers['Content-Length'] = contentLength
  response.writeHead(200, headers)
  await pipeline(Readable.fromWeb(thumbnailResponse.body), response)
}

async function lookupYoutubeTitle(request, response) {
  const body = await readRequestBody(request)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DownloadError('Send a JSON object with the YouTube URL.', 400)
  }

  const link = typeof body.url === 'string' ? parseYoutubeLink(body.url) : null
  if (!link) throw new DownloadError('Provide a valid YouTube video or playlist URL.', 400)

  const start = body.start ?? 1
  const limit = body.limit ?? playlistPageSize
  if (link.type === 'playlist' && (
    !Number.isSafeInteger(start) || start < 1 || start > 1_000_000 ||
    !Number.isSafeInteger(limit) || limit < 1 || limit > playlistPageSize
  )) {
    throw new DownloadError('Choose a valid playlist page.', 400)
  }

  const options = {
    dumpSingleJson: true,
    skipDownload: true,
    noWarnings: true,
    jsRuntimes: 'node',
  }
  if (link.type === 'playlist') {
    options.flatPlaylist = true
    options.playlistItems = `${start}-${start + limit - 1}`
  }

  let metadata
  try {
    metadata = await youtubeDl(link.url, options, { timeout: metadataTimeout })
  } catch (error) {
    console.error('Could not retrieve the YouTube title:', error)
    throw new DownloadError(
      error.killed
        ? 'Looking up the YouTube title timed out.'
        : 'yt-dlp could not retrieve the YouTube title.',
      error.killed ? 504 : 502,
    )
  }

  if (!metadata || typeof metadata !== 'object' || typeof metadata.title !== 'string' || !metadata.title.trim()) {
    throw new DownloadError('YouTube did not provide a video or playlist name.', 502)
  }

  const result = { title: metadata.title }
  if (link.type === 'video') {
    result.duration = Number.isFinite(metadata.duration) ? metadata.duration : null
  } else {
    const entries = Array.isArray(metadata.entries) ? metadata.entries : []
    result.entries = entries.map((entry, index) => ({
      index: start + index,
      id: typeof entry?.id === 'string' && /^[\w-]{11}$/.test(entry.id) ? entry.id : null,
      title: typeof entry?.title === 'string' && entry.title.trim() ? entry.title : `Video ${start + index}`,
      duration: Number.isFinite(entry?.duration) ? entry.duration : null,
    }))
    result.hasMore = entries.length === limit
  }
  sendJson(response, 200, result)
}

async function searchYoutubeVideos(request, response) {
  const body = await readRequestBody(request)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DownloadError('Send a JSON object with a search query.', 400)
  }

  const query = typeof body.query === 'string' ? body.query.trim() : ''
  if (!query || query.length > 200) {
    throw new DownloadError('Enter a search query up to 200 characters long.', 400)
  }

  let metadata
  try {
    metadata = await youtubeDl(`ytsearch${searchResultLimit}:${query}`, {
      dumpSingleJson: true,
      skipDownload: true,
      noWarnings: true,
      jsRuntimes: 'node',
      flatPlaylist: true,
      playlistItems: `1-${searchResultLimit}`,
    }, { timeout: metadataTimeout })
  } catch (error) {
    console.error('Could not search YouTube videos:', error)
    throw new DownloadError(
      error.killed
        ? 'The YouTube search timed out.'
        : 'yt-dlp could not search YouTube.',
      error.killed ? 504 : 502,
    )
  }

  const entries = Array.isArray(metadata?.entries) ? metadata.entries : []
  const results = entries
    .map((entry, index) => ({
      id: typeof entry?.id === 'string' && /^[\w-]{11}$/.test(entry.id) ? entry.id : null,
      title: typeof entry?.title === 'string' && entry.title.trim() ? entry.title : `Video ${index + 1}`,
      duration: Number.isFinite(entry?.duration) ? entry.duration : null,
    }))
    .filter((entry) => entry.id)
  sendJson(response, 200, { results })
}

export function createDownloadApiMiddleware({ allowedOrigins = [] } = {}) {
  const allowedOriginSet = new Set(allowedOrigins)
  const middleware = async (request, response, next) => {
    const pathname = new URL(request.url, 'http://localhost').pathname
    const isApiRequest = pathname.startsWith('/api/')
    const origin = request.headers.origin

    if (isApiRequest && allowedOriginSet.size > 0) {
      if (
        (origin && !allowedOriginSet.has(origin)) ||
        (!origin && pathname !== '/api/health')
      ) {
        sendError(response, 403, 'This API origin is not allowed.')
        return
      }
      if (origin) {
        response.setHeader('Access-Control-Allow-Origin', origin)
        response.setHeader('Vary', 'Origin')
      }
    }

    if (request.method === 'OPTIONS' && isApiRequest) {
      response.writeHead(204, {
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Max-Age': '600',
        ...(origin && allowedOriginSet.has(origin) ? {
          'Access-Control-Allow-Origin': origin,
          Vary: 'Origin',
        } : {}),
      })
      response.end()
      return
    }

    if (pathname === '/api/health') {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET')
        sendError(response, 405, 'Use GET to check API health.')
        return
      }
      sendJson(response, 200, { status: 'ok' })
      return
    }

    const thumbnailMatch = pathname.match(/^\/api\/thumbnail\/([\w-]{11})$/)
    if (thumbnailMatch) {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET')
        sendError(response, 405, 'Use GET to download a thumbnail.')
        return
      }
      try {
        await serveThumbnail(thumbnailMatch[1], response)
      } catch (error) {
        if (error instanceof DownloadError) {
          sendError(response, error.status, error.message)
        } else {
          console.error('Could not retrieve the video thumbnail:', error)
          sendError(response, 502, 'Could not retrieve the video thumbnail.')
        }
      }
      return
    }

    if (pathname === '/api/download') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST')
        sendError(response, 405, 'Use POST to start a download.')
        return
      }
      try {
        await createDownloadJob(request, response)
      } catch (error) {
        if (error instanceof DownloadError) {
          sendError(response, error.status, error.message)
        } else {
          console.error('Could not start local download:', error)
          sendError(response, 500, 'The local download service could not start the job.')
        }
      }
      return
    }

    if (pathname === '/api/search') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST')
        sendError(response, 405, 'Use POST to search YouTube.')
        return
      }
      try {
        await searchYoutubeVideos(request, response)
      } catch (error) {
        if (error instanceof DownloadError) {
          sendError(response, error.status, error.message)
        } else {
          console.error('Could not search YouTube videos:', error)
          sendError(response, 500, 'The local YouTube search service failed.')
        }
      }
      return
    }

    if (pathname === '/api/info') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST')
        sendError(response, 405, 'Use POST to look up a YouTube title.')
        return
      }
      try {
        await lookupYoutubeTitle(request, response)
      } catch (error) {
        if (error instanceof DownloadError) {
          sendError(response, error.status, error.message)
        } else {
          console.error('Could not look up the YouTube title:', error)
          sendError(response, 500, 'The local title lookup service failed.')
        }
      }
      return
    }

    const jobMatch = pathname.match(/^\/api\/download\/([a-f0-9-]+)\/(progress|file)$/)
    if (jobMatch) {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET')
        sendError(response, 405, 'Use GET to check or retrieve a download.')
        return
      }
      const [, jobId, action] = jobMatch
      const job = jobs.get(jobId)
      if (!job) {
        sendError(response, 404, 'This download job expired or does not exist.')
        return
      }
      if (action === 'file') {
        try {
          await serveJobFile(job, response)
        } catch (error) {
          if (!response.headersSent) sendError(response, 500, 'The completed download could not be read.')
          else response.destroy()
          console.error('Could not send the completed download:', error)
        }
      } else {
        sendJson(response, 200, {
          status: job.status,
          progress: job.progress,
          message: job.message,
          skippedItems: job.skippedItems,
          error: job.error,
        })
      }
      return
    }

    if (pathname.startsWith('/api/download/')) {
      sendError(response, 404, 'Download endpoint not found.')
      return
    }
    next()
  }

  return middleware
}

export function downloadApiPlugin() {
  const middleware = createDownloadApiMiddleware()
  return {
    name: 'youtube-downloader-local-api',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}
