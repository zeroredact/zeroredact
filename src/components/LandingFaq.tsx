import { useId } from 'react'
import { ChevronDown } from 'lucide-react'
import { useI18n } from '~/i18n/context'

export function LandingFaq() {
  const { m } = useI18n()
  const headingId = useId()

  return (
    <section
      data-testid="landing-faq"
      aria-labelledby={headingId}
      className="mt-7 border-t border-line pt-5"
    >
      <h2 id={headingId} className="mb-3 text-xs font-semibold text-ink">
        {m.landing.faqTitle}
      </h2>

      <div className="divide-y divide-line border-t border-b border-line">
        {m.landing.faq.map((item) => (
          <details key={item.q} className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-3 text-left text-xs font-medium text-ink transition-colors hover:text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 [&::-webkit-details-marker]:hidden">
              <span>{item.q}</span>
              <ChevronDown
                className="h-4 w-4 shrink-0 text-muted transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <p className="pb-3.5 pr-6 text-xs leading-relaxed text-ink-soft">{item.a}</p>
          </details>
        ))}
      </div>
    </section>
  )
}
