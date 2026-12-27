import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { downloadApiPlugin } from './server/download.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), downloadApiPlugin()],
  base: '/youtube-downloader/',
})
