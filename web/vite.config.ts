import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5180,
    strictPort: true,
    // Same-origin API so the session and CSRF cookies work. Start it with `cipher serve`.
    proxy: { '/api': process.env.CIPHER_API ?? 'http://127.0.0.1:8000' },
  },
})
