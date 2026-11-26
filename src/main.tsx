import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '~/styles/app.css'
import { App } from './App'
import { I18nProvider } from '~/i18n/context'
import { loadPdfLib, loadPdfjs } from '~/lib/files'
import { registerServiceWorker } from '~/lib/pwa'

void registerServiceWorker()
void loadPdfLib()
void loadPdfjs()

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
)
