import type { en } from './messages/en'

export type LocaleDirection = 'ltr' | 'rtl'

/**
 * Recursively widens string literal properties of the canonical English dictionary into `string`
 * while preserving exact function parameter and return signatures. Every future locale exports an
 * object `satisfies Messages`, guaranteeing compile-time key and parameter parity.
 */
export type WidenMessage<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => WidenMessage<R>
    : T extends object
      ? { [K in keyof T]: WidenMessage<T[K]> }
      : T

export type Messages = WidenMessage<typeof en>
