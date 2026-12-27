import { useEffect, useRef, useState } from 'react'

const playlistPageSize = 40
const apiBaseUrl = (
  import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.DEV ? '' : 'https://youtube-downloader-api.onrender.com')
).replace(/\/+$/, '')

function apiUrl(path) {
  return `${apiBaseUrl}${path}`
}

function Icon({ name, size = 20 }) {
  const paths = {
    arrow: <><path d="M7 17 17 7" /><path d="M7 7h10v10" /></>,
    chevron: <path d="m9 18 6-6-6-6" />,
    download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" /></>,
    link: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
    lock: <><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>,
    moon: <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />,
    music: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>,
    playlist: <><rect x="3" y="4" width="13" height="16" rx="2" /><path d="M7 8h5M7 12h5M7 16h3M19 8v9" /><circle cx="19" cy="19" r="2" /></>,
    play: <path d="m8 5 12 7-12 7z" />,
    sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></>,
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

function parseYoutubeLink(value) {
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    if (!['http:', 'https:'].includes(url.protocol)) return null
    if (!['youtu.be', 'youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(host)) return null

    const playlistId = url.searchParams.get('list')
    if (playlistId && /^[\w-]{2,100}$/.test(playlistId)) {
      const videoId = host === 'youtu.be'
        ? url.pathname.split('/').filter(Boolean)[0]
        : url.pathname === '/watch'
          ? url.searchParams.get('v')
          : url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1]
      return {
        type: 'playlist',
        id: playlistId,
        videoId: videoId && /^[\w-]{11}$/.test(videoId) ? videoId : null,
      }
    }

    const videoId = host === 'youtu.be'
      ? url.pathname.split('/').filter(Boolean)[0]
      : url.pathname === '/watch'
        ? url.searchParams.get('v')
        : url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1]
    return videoId && /^[\w-]{11}$/.test(videoId) ? { type: 'video', id: videoId, videoId } : null
  } catch {
    return null
  }
}

function parseClipTime(value) {
  const parts = value.trim().split(':')
  if (!value.trim() || parts.length > 3 || parts.some((part) => !/^\d+$/.test(part))) return null

  const values = parts.map(Number)
  if (parts.length > 1 && values.at(-1) >= 60) return null
  if (parts.length === 3 && values[1] >= 60) return null
  if (parts.length === 1) return values[0]
  if (parts.length === 2) return values[0] * 60 + values[1]
  return values[0] * 3600 + values[1] * 60 + values[2]
}

function formatDuration(duration) {
  if (!Number.isFinite(duration) || duration < 0) return null
  const totalSeconds = Math.floor(duration)
  const seconds = String(totalSeconds % 60).padStart(2, '0')
  const totalMinutes = Math.floor(totalSeconds / 60)
  if (totalMinutes >= 60) {
    return `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, '0')}:${seconds}`
  }
  return `${totalMinutes}:${seconds}`
}

function createDownloadFilename(title, fallback, extension) {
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
  return `${safeTitle}.${extension}`
}

async function getApiErrorMessage(response, fallback) {
  const responseBody = await response.text()
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('text/html') || /^\s*<(?:!doctype html|html)\b/i.test(responseBody)) {
    return `The API returned an HTML error page (HTTP ${response.status}). Check VITE_API_BASE_URL and the backend service status.`
  }
  return responseBody || `${fallback} (${response.status}).`
}

function App() {
  const [theme, setTheme] = useState(() => {
    const savedTheme = window.localStorage.getItem('youtube-downloader-theme')
    return savedTheme === 'light' ? 'light' : 'dark'
  })
  const [url, setUrl] = useState('')
  const titleLookupId = useRef(0)
  const [format, setFormat] = useState('mp4')
  const [quality, setQuality] = useState('1080p')
  const [audioQuality, setAudioQuality] = useState('192')
  const [clipStart, setClipStart] = useState('')
  const [clipEnd, setClipEnd] = useState('')
  const [video, setVideo] = useState(null)
  const [searchResults, setSearchResults] = useState([])
  const [isSearching, setIsSearching] = useState(false)
  const [error, setError] = useState('')
  const [isDownloading, setIsDownloading] = useState(false)
  const [isDownloadingThumbnail, setIsDownloadingThumbnail] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState(null)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem('youtube-downloader-theme', theme)
  }, [theme])

  async function searchYoutubeLink(value) {
    const lookupId = ++titleLookupId.current
    setError('')
    const submittedUrl = value.trim()
    const parsedLink = parseYoutubeLink(submittedUrl)
    if (!parsedLink) {
      setVideo(null)
      if (!submittedUrl) {
        setSearchResults([])
        setIsSearching(false)
        setError('Enter a YouTube URL or search query.')
        return
      }

      setSearchResults([])
      setIsSearching(true)
      try {
        const response = await fetch(apiUrl('/api/search'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: submittedUrl }),
        })
        if (!response.ok) {
          throw new Error(await getApiErrorMessage(response, 'YouTube search failed'))
        }

        const resultData = await response.json()
        if (!Array.isArray(resultData.results)) {
          throw new Error('The YouTube search service returned an invalid result list.')
        }
        if (lookupId !== titleLookupId.current) return
        setSearchResults(resultData.results)
        setIsSearching(false)
        if (resultData.results.length === 0) setError('No YouTube videos found. Try a different search.')
      } catch (searchError) {
        if (lookupId !== titleLookupId.current) return
        setIsSearching(false)
        setError(
          searchError instanceof TypeError
            ? 'The local YouTube search service could not be reached. Restart the app with npm run dev.'
            : `Could not search YouTube: ${searchError.message}`,
        )
      }
      return
    }

    setSearchResults([])
    setIsSearching(false)
    setVideo({
      ...parsedLink,
      title: '',
      titleLoading: true,
      thumbnail: parsedLink.videoId
        ? `https://i.ytimg.com/vi/${encodeURIComponent(parsedLink.videoId)}/hqdefault.jpg`
        : null,
    })

    try {
      const response = await fetch(apiUrl('/api/info'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: submittedUrl,
          ...(parsedLink.type === 'playlist' ? { start: 1, limit: playlistPageSize } : {}),
        }),
      })
      if (!response.ok) {
        throw new Error(await getApiErrorMessage(response, 'Title lookup failed'))
      }

      const metadata = await response.json()
      if (typeof metadata.title !== 'string' || !metadata.title.trim()) {
        throw new Error('The title lookup service returned no name.')
      }
      if (lookupId !== titleLookupId.current) return
      setVideo((current) => current ? {
        ...current,
        title: metadata.title,
        duration: Number.isFinite(metadata.duration) ? metadata.duration : null,
        titleLoading: false,
        items: Array.isArray(metadata.entries) ? metadata.entries : [],
        hasMoreItems: Boolean(metadata.hasMore),
        loadingMoreItems: false,
      } : current)
    } catch (lookupError) {
      if (lookupId !== titleLookupId.current) return
      setVideo((current) => current ? { ...current, titleLoading: false } : current)
      setError(
        lookupError instanceof TypeError
          ? 'The local title lookup service could not be reached. Restart the app with npm run dev.'
          : `Could not retrieve the video or playlist name: ${lookupError.message}`,
      )
    }
  }

  function handleSubmit(event) {
    event.preventDefault()
    void searchYoutubeLink(url)
  }

  function handlePastedText(value) {
    setUrl(value)
    if (value.trim()) {
      void searchYoutubeLink(value)
    } else {
      titleLookupId.current += 1
      setVideo(null)
      setSearchResults([])
      setIsSearching(false)
      setError('')
    }
  }

  function selectSearchResult(result) {
    const videoUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(result.id)}`
    titleLookupId.current += 1
    setUrl(videoUrl)
    setSearchResults([])
    setIsSearching(false)
    setError('')
    setVideo({
      type: 'video',
      id: result.id,
      videoId: result.id,
      title: result.title,
      duration: result.duration,
      titleLoading: false,
      thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(result.id)}/hqdefault.jpg`,
    })
  }

  async function handleLoadMoreItems() {
    if (!video || video.type !== 'playlist' || !video.hasMoreItems || video.loadingMoreItems) return
    const lookupId = titleLookupId.current
    const playlistId = video.id
    const start = video.items.length + 1
    setError('')
    setVideo((current) => current ? { ...current, loadingMoreItems: true } : current)

    try {
      const response = await fetch(apiUrl('/api/info'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), start, limit: playlistPageSize }),
      })
      if (!response.ok) {
        throw new Error(await getApiErrorMessage(response, 'Playlist lookup failed'))
      }

      const metadata = await response.json()
      if (!Array.isArray(metadata.entries)) {
        throw new Error('The playlist lookup service returned no video list.')
      }
      if (lookupId !== titleLookupId.current) return
      setVideo((current) => current?.id === playlistId && current.type === 'playlist'
        ? {
            ...current,
            items: [...current.items, ...metadata.entries],
            hasMoreItems: Boolean(metadata.hasMore),
            loadingMoreItems: false,
          }
        : current)
    } catch (lookupError) {
      if (lookupId !== titleLookupId.current) return
      setVideo((current) => current ? { ...current, loadingMoreItems: false } : current)
      setError(
        lookupError instanceof TypeError
          ? 'The local playlist service could not be reached. Restart the app with npm run dev.'
          : `Could not load more playlist videos: ${lookupError.message}`,
      )
    }
  }

  async function handleDownload(target = null) {
    if (!video || isDownloading) return
    const downloadTarget = target ?? { url: url.trim(), id: video.id, title: video.title, type: video.type }
    setError('')
    setIsDownloading(true)
    setDownloadProgress({ percent: null, message: 'Starting download…' })

    try {
      const response = await fetch(apiUrl('/api/download'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: downloadTarget.url,
          ...(downloadTarget.type === 'playlist' ? { title: downloadTarget.title } : {}),
          format,
          quality,
          audioQuality,
          ...(downloadTarget.clip ? { clip: downloadTarget.clip } : {}),
        }),
      })

      if (!response.ok) {
        throw new Error(await getApiErrorMessage(response, 'Download failed'))
      }

      const { jobId } = await response.json()
      const fileName = createDownloadFilename(
        downloadTarget.title,
        downloadTarget.id,
        downloadTarget.type === 'playlist' ? 'zip' : format,
      )
      let job
      do {
        await new Promise((resolve) => window.setTimeout(resolve, 500))
        const progressResponse = await fetch(apiUrl(`/api/download/${encodeURIComponent(jobId)}/progress`))
        if (!progressResponse.ok) {
          throw new Error(await getApiErrorMessage(progressResponse, 'Progress check failed'))
        }
        job = await progressResponse.json()
        setDownloadProgress({
          percent: Number.isFinite(job.progress) && job.progress > 0 ? Math.min(job.progress, 95) : null,
          message: job.message,
        })
        if (job.status === 'failed') throw new Error(job.error || 'The download failed.')
      } while (job.status !== 'ready')

      const fileResponse = await fetch(apiUrl(`/api/download/${encodeURIComponent(jobId)}/file`))
      if (!fileResponse.ok) {
        throw new Error(await getApiErrorMessage(fileResponse, 'Download failed'))
      }

      const reader = fileResponse.body.getReader()
      const chunks = []
      const totalBytes = Number(fileResponse.headers.get('Content-Length')) || 0
      let receivedBytes = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        receivedBytes += value.length
        const transferPercent = totalBytes ? (receivedBytes / totalBytes) * 5 : 0
        setDownloadProgress({
          percent: Math.min(100, 95 + transferPercent),
          message: totalBytes ? 'Saving file…' : 'Receiving file…',
        })
      }

      const contentType = fileResponse.headers.get('Content-Type') || 'application/octet-stream'
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        throw new Error('The download service returned an unexpected response.')
      }
      const blob = new Blob(chunks, { type: contentType })
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = fileName
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)

      setDownloadProgress({
        percent: 100,
        message: job.skippedItems
          ? 'Download complete — some playlist videos were skipped'
          : 'Download complete',
      })
      window.setTimeout(() => setDownloadProgress(null), 2500)
    } catch (downloadError) {
      setDownloadProgress(null)
      setError(
        downloadError instanceof TypeError
          ? 'The local download service could not be reached. Restart the app with npm run dev.'
          : downloadError.message,
      )
    } finally {
      setIsDownloading(false)
    }
  }

  async function handleThumbnailDownload() {
    if (!video?.videoId || isDownloadingThumbnail) return
    setError('')
    setIsDownloadingThumbnail(true)

    try {
      const response = await fetch(apiUrl(`/api/thumbnail/${encodeURIComponent(video.videoId)}`))
      if (!response.ok) {
        throw new Error(await getApiErrorMessage(response, 'Thumbnail download failed'))
      }

      const blob = await response.blob()
      if (blob.type !== 'image/jpeg') throw new Error('The thumbnail service returned an unexpected file.')

      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = `youtube-thumbnail-${video.videoId}.jpg`
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    } catch (thumbnailError) {
      setError(
        thumbnailError instanceof TypeError
          ? 'The thumbnail service could not be reached.'
          : thumbnailError.message,
      )
    } finally {
      setIsDownloadingThumbnail(false)
    }
  }

  function handleClipDownload() {
    if (!video || video.type !== 'video') return
    const start = parseClipTime(clipStart)
    const end = parseClipTime(clipEnd)
    if (start === null || end === null) {
      setError('Enter clip start and end as seconds, MM:SS, or HH:MM:SS.')
      return
    }
    if (end <= start) {
      setError('Clip end time must be after the start time.')
      return
    }

    void handleDownload({
      url: url.trim(),
      id: video.id,
      title: video.title,
      type: 'video',
      clip: { start, end },
    })
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="mx-auto flex min-h-16 w-full max-w-[60rem] items-center justify-between gap-4 border-b border-line px-5 max-sm:min-h-14 max-sm:px-3.5">
        <a className="inline-flex items-center gap-2.5 font-heading text-sm font-bold text-text no-underline" href="#downloader">
          <span className="grid size-[27px] place-items-center rounded-md bg-accent text-white"><Icon name="download" size={18} /></span>
          <span>YouTube Downloader</span>
        </a>
        <button
          className="inline-flex min-h-[34px] items-center gap-2 rounded-md border border-line bg-panel px-2.5 text-[10px] font-semibold text-muted transition-colors hover:border-line-strong hover:text-text"
          type="button"
          onClick={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')}
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
          <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
        </button>
      </header>

      <main className="mx-auto flex w-full max-w-[47.5rem] flex-1 items-start px-4 py-[30px] max-sm:px-3 max-sm:py-[34px]">
        <section className="w-full" id="downloader" aria-labelledby="page-heading">
          <div className="rounded-lg border border-line bg-panel px-9 pb-6 pt-7 shadow-panel max-sm:px-[15px] max-sm:pb-[19px] max-sm:pt-[29px]">
            <form onSubmit={handleSubmit}>
              <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-2 max-sm:grid-cols-[minmax(0,1fr)_72px] max-sm:gap-1.5">
                <div className="flex h-[49px] min-w-0 items-center gap-[9px] rounded-md border border-line-strong bg-field px-[7px] pl-3 text-subtle transition-[border-color,box-shadow] focus-within:border-accent focus-within:ring-3 focus-within:ring-accent-soft max-sm:gap-1.5 max-sm:pl-2">
                  <Icon name="link" size={19} />
                  <input
                    id="video-url"
                    className="h-full w-full min-w-0 border-0 bg-transparent text-[11px] text-text outline-none placeholder:text-subtle max-sm:text-[10px]"
                    type="text"
                    aria-label="YouTube video, playlist, or search query"
                    placeholder="Paste a link or search YouTube..."
                    value={url}
                    onPaste={(event) => {
                      const pastedText = event.clipboardData.getData('text')
                      if (!pastedText.trim()) return
                      event.preventDefault()
                      handlePastedText(pastedText)
                    }}
                    onChange={(event) => {
                      titleLookupId.current += 1
                      setUrl(event.target.value)
                      setVideo(null)
                      setSearchResults([])
                      setIsSearching(false)
                      if (error) setError('')
                    }}
                    aria-describedby={error ? 'form-message' : undefined}
                    required
                  />
                  <button className="h-[29px] shrink-0 rounded border border-line bg-panel-raised px-[9px] text-[9px] text-muted transition-colors hover:text-text max-sm:h-[27px] max-sm:px-1.5 max-sm:text-[8px]" type="button" onClick={async () => {
                    try {
                      const clipboardText = await navigator.clipboard.readText()
                      handlePastedText(clipboardText)
                    } catch {
                      setError('Clipboard access is unavailable. Paste your link into the field instead.')
                    }
                  }}>Paste</button>
                </div>
                <button className="flex min-h-[49px] items-center justify-center rounded-md bg-accent text-[11px] font-bold text-white transition-colors hover:bg-accent-hover max-sm:text-[10px]" type="submit">Search</button>
              </div>
            </form>

            <p className="m-0 text-center text-[12px] text-muted max-sm:text-[11px]"><br />Download MP4, MP3, Playlists and Thumbnails</p>

            {error && <p className="mb-0 mt-4 rounded-md border border-accent/25 bg-accent-soft px-3 py-2.5 text-[11px] leading-relaxed text-accent" id="form-message" role="alert">{error}</p>}

            {isSearching && <p className="mb-0 mt-4 text-center text-[10px] text-muted" role="status">Searching YouTube…</p>}

            {searchResults.length > 0 && (
              <div className="mt-4 overflow-hidden rounded-md border border-line">
                <div className="flex items-center justify-between bg-panel-raised px-3 py-2 text-[9px] font-bold text-muted">
                  <span>Search results</span>
                  <span>{searchResults.length}</span>
                </div>
                <div className="max-h-[280px] divide-y divide-line overflow-y-auto">
                  {searchResults.map((result, index) => (
                    <button
                      className="flex w-full min-w-0 items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-panel-raised"
                      type="button"
                      key={`${index}-${result.id}`}
                      onClick={() => selectSearchResult(result)}
                    >
                      <img className="h-[42px] w-[74px] shrink-0 rounded object-cover" src={`https://i.ytimg.com/vi/${encodeURIComponent(result.id)}/mqdefault.jpg`} alt="" />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] font-semibold text-text">{result.title}</strong>
                        <span className="text-[9px] text-muted">{formatDuration(result.duration) || 'YouTube video'}</span>
                      </span>
                      <span className="shrink-0 text-[9px] font-semibold text-accent">Select</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {video && (
              <div className="mt-[22px] border-t border-line pt-[17px]">
                <div className="flex min-w-0 items-center gap-3">
                  {video.thumbnail
                    ? <img className="h-[57px] w-[92px] shrink-0 rounded object-cover max-sm:h-[48px] max-sm:w-[77px]" src={video.thumbnail} alt="YouTube video thumbnail" />
                    : <div className="grid h-[57px] w-[92px] shrink-0 place-items-center rounded bg-panel-raised text-muted max-sm:h-[48px] max-sm:w-[77px]"><Icon name="playlist" size={23} /></div>}
                  <div className="flex min-w-0 flex-col gap-1">
                    <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-[11px] font-bold text-text">{video.titleLoading ? 'Looking up name…' : video.title || (video.type === 'playlist' ? 'Playlist name unavailable' : 'Video name unavailable')}</strong>
                    <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] text-muted">{video.type === 'playlist' ? 'All playlist videos will be saved as one ZIP.' : `Video ID: ${video.id}${formatDuration(video.duration) ? ` · ${formatDuration(video.duration)}` : ''}`}</span>
                  </div>
                </div>
                <div className={`mt-[13px] grid items-end gap-[9px] border-t border-line pt-3 max-sm:grid-cols-2 max-sm:gap-2 ${video.videoId ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px_144px]' : 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px]'}`}>
                  <label className="flex min-w-0 flex-col gap-[5px]">
                    <span className="text-[8px] font-bold tracking-[.7px] text-subtle">FORMAT</span>
                    <span className="relative flex h-[37px] min-w-0 items-center gap-[7px] rounded border border-line-strong bg-field px-[9px]">
                      <span className={`shrink-0 ${format === 'mp3' ? 'text-accent' : 'text-muted'}`}><Icon name={format === 'mp3' ? 'music' : 'play'} size={15} /></span>
                      <select className="h-full w-full min-w-0 appearance-none bg-transparent pr-[17px] text-[9px] text-text outline-none" value={format} onChange={(event) => setFormat(event.target.value)} aria-label="Format">
                        <option className="bg-panel text-text" value="mp4">MP4 Video</option>
                        <option className="bg-panel text-text" value="mp3">MP3 Audio</option>
                      </select>
                      <span className="pointer-events-none absolute right-2 text-subtle"><Icon name="chevron" size={15} /></span>
                    </span>
                  </label>
                  <label className="flex min-w-0 flex-col gap-[5px]">
                    <span className="text-[8px] font-bold tracking-[.7px] text-subtle">{format === 'mp3' ? 'MP3 BITRATE' : 'VIDEO QUALITY'}</span>
                    <span className="relative flex h-[37px] min-w-0 items-center gap-[7px] rounded border border-line-strong bg-field px-[9px]">
                      <span className="shrink-0 text-muted"><Icon name={format === 'mp3' ? 'music' : 'sun'} size={15} /></span>
                      <select className="h-full w-full min-w-0 appearance-none bg-transparent pr-[17px] text-[9px] text-text outline-none" value={format === 'mp3' ? audioQuality : quality} onChange={(event) => format === 'mp3' ? setAudioQuality(event.target.value) : setQuality(event.target.value)} aria-label={format === 'mp3' ? 'MP3 bitrate' : 'Video quality'}>
                        {format === 'mp3'
                          ? <>
                            <option className="bg-panel text-text" value="128">128 kbps</option>
                            <option className="bg-panel text-text" value="192">192 kbps</option>
                            <option className="bg-panel text-text" value="256">256 kbps</option>
                            <option className="bg-panel text-text" value="320">320 kbps</option>
                          </>
                          : <>
                            <option className="bg-panel text-text" value="2160p">4K Ultra HD</option>
                            <option className="bg-panel text-text" value="1080p">1080p Full HD</option>
                            <option className="bg-panel text-text" value="720p">720p HD</option>
                            <option className="bg-panel text-text" value="480p">480p</option>
                            <option className="bg-panel text-text" value="360p">360p</option>
                          </>}
                      </select>
                      <span className="pointer-events-none absolute right-2 text-subtle"><Icon name="chevron" size={15} /></span>
                    </span>
                  </label>
                  <button className={`flex min-h-[37px] w-full items-center justify-center gap-1.5 rounded bg-accent px-2 text-[10px] font-bold text-white transition-colors hover:bg-accent-hover disabled:cursor-wait disabled:opacity-65 ${video.videoId ? 'max-sm:col-span-1' : 'max-sm:col-span-2'}`} type="button" onClick={() => handleDownload()} disabled={isDownloading}>
                    <Icon name="download" size={16} /> {isDownloading ? 'Downloading…' : video.type === 'playlist' ? 'Download ZIP' : 'Download'}
                  </button>
                  {video.videoId && (
                    <button className="flex min-h-[37px] w-full items-center justify-center gap-1.5 rounded bg-accent px-2 text-[10px] font-bold text-white transition-colors hover:bg-accent-hover disabled:cursor-wait disabled:opacity-65" type="button" onClick={handleThumbnailDownload} disabled={isDownloadingThumbnail}>
                      <Icon name="download" size={15} /> {isDownloadingThumbnail ? 'Saving…' : 'Thumbnail'}
                    </button>
                  )}
                </div>
                {video.type === 'playlist' && (
                  <div className="mt-3 overflow-hidden rounded-md border border-line">
                    <div className="flex items-center justify-between bg-panel-raised px-3 py-2 text-[9px] font-bold text-muted">
                      <span>Playlist videos</span>
                      <span>{video.items?.length ?? 0}{video.hasMoreItems ? '+' : ''}</span>
                    </div>
                    <div className="max-h-[280px] divide-y divide-line overflow-y-auto">
                      {video.titleLoading
                        ? <p className="m-0 px-3 py-3 text-[10px] text-muted">Loading playlist videos…</p>
                        : video.items?.length
                          ? video.items.map((item, index) => (
                            <div className="flex min-h-11 items-center gap-2 px-2.5 py-1.5" key={`${index}-${item.id ?? item.title}`}>
                              <span className="w-5 shrink-0 text-right text-[9px] text-subtle">{item.index ?? index + 1}</span>
                              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[10px] text-text" title={item.title}>{item.title}</span>
                              {formatDuration(item.duration) && <span className="shrink-0 text-[9px] tabular-nums text-muted">{formatDuration(item.duration)}</span>}
                              <button
                                className="flex min-h-[29px] shrink-0 items-center justify-center gap-1 rounded border border-line-strong bg-panel-raised px-2 text-[9px] font-semibold text-muted transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                                type="button"
                                onClick={() => handleDownload({
                                  url: `https://www.youtube.com/watch?v=${encodeURIComponent(item.id)}`,
                                  id: item.id,
                                  title: item.title,
                                  type: 'video',
                                })}
                                disabled={!item.id || isDownloading}
                                aria-label={`Download ${item.title}`}
                                title={item.id ? `Download ${item.title}` : 'This video is unavailable'}
                              >
                                <Icon name="download" size={13} /> Download
                              </button>
                            </div>
                          ))
                          : <p className="m-0 px-3 py-3 text-[10px] text-muted">No playlist videos could be listed. You can still download the playlist as a ZIP.</p>}
                    </div>
                    {video.hasMoreItems && (
                      <button
                        className="w-full border-t border-line bg-panel-raised px-3 py-2.5 text-[10px] font-semibold text-muted transition-colors hover:text-text disabled:cursor-wait disabled:opacity-60"
                        type="button"
                        onClick={handleLoadMoreItems}
                        disabled={video.loadingMoreItems}
                      >
                        {video.loadingMoreItems ? 'Loading videos…' : 'Load more videos'}
                      </button>
                    )}
                  </div>
                )}
                {video.type === 'video' && (
                  <details className="mt-3 rounded-md border border-line">
                    <summary className="cursor-pointer px-3 py-2.5 text-[10px] font-semibold text-muted hover:text-text">Clip a section</summary>
                    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_100px] gap-2 border-t border-line p-3 max-sm:grid-cols-2">
                      <label className="flex min-w-0 flex-col gap-1">
                        <span className="text-[8px] font-bold tracking-[.7px] text-subtle">START TIME</span>
                        <input
                          className="h-[35px] min-w-0 rounded border border-line-strong bg-field px-2 text-[10px] text-text outline-none placeholder:text-subtle focus:border-accent"
                          type="text"
                          value={clipStart}
                          onChange={(event) => setClipStart(event.target.value)}
                          aria-label="Clip start time"
                          placeholder="00:00"
                        />
                      </label>
                      <label className="flex min-w-0 flex-col gap-1">
                        <span className="text-[8px] font-bold tracking-[.7px] text-subtle">END TIME</span>
                        <input
                          className="h-[35px] min-w-0 rounded border border-line-strong bg-field px-2 text-[10px] text-text outline-none placeholder:text-subtle focus:border-accent"
                          type="text"
                          value={clipEnd}
                          onChange={(event) => setClipEnd(event.target.value)}
                          aria-label="Clip end time"
                          placeholder="01:30"
                        />
                      </label>
                      <button
                        className="flex min-h-[35px] items-center justify-center rounded bg-accent px-2 text-[10px] font-bold text-white transition-colors hover:bg-accent-hover disabled:cursor-wait disabled:opacity-65 max-sm:col-span-2"
                        type="button"
                        onClick={handleClipDownload}
                        disabled={isDownloading}
                      >
                        Clip it
                      </button>
                    </div>
                    <p className="m-0 px-3 pb-3 text-[9px] text-subtle">Use seconds, MM:SS, or HH:MM:SS. Current format and quality settings apply.</p>
                  </details>
                )}
              </div>
            )}

            {downloadProgress && (
              <div className="mt-4" role="status" aria-live="polite">
                <div className="mb-1.5 flex justify-between gap-3 text-[10px] text-muted">
                  <span>{downloadProgress.message}</span>
                  <strong className="text-text">
                    {downloadProgress.percent === null ? 'Working…' : `${Math.floor(downloadProgress.percent)}%`}
                  </strong>
                </div>
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full bg-panel-raised"
                  role="progressbar"
                  aria-label="Download progress"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-valuenow={downloadProgress.percent ?? undefined}
                  aria-valuetext={downloadProgress.percent === null ? 'Progress is being prepared' : undefined}
                >
                  <span
                    className={`block h-full rounded-full bg-accent ${
                      downloadProgress.percent === null ? 'w-1/3 animate-pulse' : 'transition-[width] duration-300'
                    }`}
                    style={downloadProgress.percent === null ? undefined : { width: `${downloadProgress.percent}%` }}
                  />
                </div>
                <p className="mb-0 mt-2 text-[9px] text-muted">Preparing or clipping a video can take a while; the bar advances when progress is available.</p>
              </div>
            )}

          </div>
        </section>
      </main>
    </div>
  )
}

export default App
