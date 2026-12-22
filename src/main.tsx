import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

import { parseEmailAction } from './lib/emailAction'

const action = parseEmailAction(new URL(window.location.href))
if (action) window.history.replaceState(null, '', '/')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initialAction={action} />
  </StrictMode>,
)
