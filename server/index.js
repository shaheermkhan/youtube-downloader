import { createServer } from 'node:http'
import { createDownloadApiMiddleware } from './download.js'

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)
if (allowedOrigins.length === 0) {
  throw new Error('Set ALLOWED_ORIGINS to the exact GitHub Pages origin before starting the API.')
}

const port = Number(process.env.PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port.')
}

const middleware = createDownloadApiMiddleware({ allowedOrigins })
const server = createServer((request, response) => {
  middleware(request, response, () => {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('Not found.')
  }).catch((error) => {
    console.error('The API request failed unexpectedly:', error)
    if (response.headersSent) {
      response.destroy()
    } else {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end('The API request failed unexpectedly.')
    }
  })
})

server.listen(port, '0.0.0.0', () => {
  console.info(`YouTube Downloader API listening on port ${port}.`)
})
