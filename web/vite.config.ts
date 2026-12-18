import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  // Dev server only: reuse the server's seed password so the top-bar persona switch signs in
  // without a login screen. `vite build` never sees it, so production bundles carry no password.
  define:
    command === 'serve' &&
    process.env.CIPHER_DEMO === '1' &&
    process.env.CIPHER_DEMO_PASSWORD &&
    !process.env.VITE_DEMO_PASSWORD
      ? { 'import.meta.env.VITE_DEMO_PASSWORD': JSON.stringify(process.env.CIPHER_DEMO_PASSWORD) }
      : {},
  plugins: [react(), tailwindcss()],
  server: {
    port: 5180,
    strictPort: true,
    // Same-origin API so the session and CSRF cookies work. Start it with `cipher serve`.
    proxy: { '/api': process.env.CIPHER_API ?? 'http://127.0.0.1:8000' },
  },
}))
