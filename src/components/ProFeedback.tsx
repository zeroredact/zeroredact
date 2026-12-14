import { ExternalLink } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { useI18n } from '~/i18n/context'

// A plain link, not a request: nothing from the Vault host is loaded inside the app, and
// `noreferrer` keeps this page's address from being sent along.
export const VAULT_URL = 'https://vault.zeroredact.com/from-zeroredact'

export function ProFeedback() {
  const { m } = useI18n()
  return (
    <aside
      aria-labelledby="pro-feedback-title"
      className="mx-auto mt-8 flex max-w-3xl flex-col items-start gap-3 rounded-xl border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <h2 id="pro-feedback-title" className="text-sm font-semibold text-ink">
          {m.pro.title}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-ink-soft">{m.pro.features}</p>
        <p className="mt-1 text-[11px] text-muted">{m.pro.note}</p>
      </div>
      <Button asChild variant="outline" size="sm" className="shrink-0">
        <a
          data-testid="pro-feedback-link"
          href={VAULT_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>{m.pro.button}</span>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </Button>
    </aside>
  )
}
