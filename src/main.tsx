import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '~/styles/app.css'
import { App } from './App'
import { loadPdfLib, loadPdfjs } from '~/lib/files'
import { registerServiceWorker } from '~/lib/pwa'

void registerServiceWorker()
void loadPdfLib()
void loadPdfjs()

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
