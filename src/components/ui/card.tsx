import * as React from 'react'
import { cn } from '~/lib/utils'

export const Card = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div
    className={cn('rounded-xl border border-line bg-surface shadow-card', className)}
    {...props}
  />
)

export const CardHeader = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div className={cn('flex flex-col gap-1.5 p-5 sm:p-6', className)} {...props} />
)

export const CardTitle = ({ className, ...props }: React.ComponentProps<'h2'>) => (
  <h2 className={cn('text-lg font-semibold tracking-tight text-ink', className)} {...props} />
)

export const CardDescription = ({ className, ...props }: React.ComponentProps<'p'>) => (
  <p className={cn('text-sm text-ink-soft', className)} {...props} />
)

export const CardContent = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div className={cn('p-5 pt-0 sm:p-6 sm:pt-0', className)} {...props} />
)
