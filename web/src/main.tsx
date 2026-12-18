import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './work.css'
import App from './App.tsx'
import { SessionProvider } from './components/SessionProvider'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <App />
    </SessionProvider>
  </StrictMode>,
)
