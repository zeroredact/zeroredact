import type * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '~/lib/utils'

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium',
  {
    variants: {
      tone: {
        neutral: 'bg-subtle text-ink-soft ring-1 ring-inset ring-line',
        success: 'bg-success-subtle text-success ring-1 ring-inset ring-success/20',
        warning: 'bg-warning-subtle text-warning ring-1 ring-inset ring-warning/20',
        danger: 'bg-danger-subtle text-danger ring-1 ring-inset ring-danger/20',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
)

export function Badge({
  className,
  tone,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />
}
