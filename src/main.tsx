import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { configurePdfjsWorker } from '@zeroredact/core'
import '~/styles/app.css'
import { App } from './App'
import { I18nProvider } from '~/i18n/context'
import { registerServiceWorker } from '~/lib/pwa'

configurePdfjsWorker(async () => {
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  return workerUrl
})

void registerServiceWorker()

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
)
