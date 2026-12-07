import type { MetadataField } from '@zeroredact/core'
import { en } from './messages/en'
import type { LocaleDirection, Messages } from './types'

export const SUPPORTED_LOCALES = ['en'] as const

export type Locale = (typeof SUPPORTED_LOCALES)[number]

export const DEFAULT_LOCALE: Locale = 'en'

export const LOCALE_STORAGE_KEY = 'zero-redact.locale'

export const LOCALE_LABELS: Record<Locale, string> = {
  en: 'English',
}

export const LOCALE_DIR: Record<Locale, LocaleDirection> = {
  en: 'ltr',
}

export const DICTIONARIES: Record<Locale, Messages> = {
  en,
}

/**
 * Matches a BCP-47 tag (`"en"`, `"en-US"`, `"fr_CA"`) to a supported locale via exact match or
 * primary language subtag. Returns `null` if unsupported.
 */
export function resolveLocaleTag(tag: string | null | undefined): Locale | null {
  if (!tag) return null
  const normalized = tag.trim().toLowerCase().replace(/_/g, '-')
  if (!normalized) return null

  for (const locale of SUPPORTED_LOCALES) {
    if (locale.toLowerCase() === normalized) return locale
  }

  const primary = normalized.split('-')[0]
  if (!primary) return null
  for (const locale of SUPPORTED_LOCALES) {
    if (locale.toLowerCase() === primary) return locale
  }
  return null
}

/**
 * Resolves the initial locale from `localStorage` first, then browser language preferences,
 * falling back cleanly to `DEFAULT_LOCALE` (`'en'`). Safe when storage is restricted or absent.
 */
export function resolveInitialLocale(options?: {
  storage?: Pick<Storage, 'getItem'> | null
  languages?: readonly string[]
}): Locale {
  try {
    const storage =
      options && 'storage' in options
        ? options.storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null
    const stored = storage?.getItem(LOCALE_STORAGE_KEY)
    const fromStorage = resolveLocaleTag(stored)
    if (fromStorage) return fromStorage
  } catch {
    // Ignore restricted/private-mode storage access errors.
  }

  const langs =
    options?.languages ??
    (typeof navigator !== 'undefined'
      ? navigator.languages?.length
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []
      : [])

  for (const candidate of langs) {
    const matched = resolveLocaleTag(candidate)
    if (matched) return matched
  }

  return DEFAULT_LOCALE
}

export function persistLocale(locale: Locale): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
    }
  } catch {
    // Ignore storage write errors (e.g. strict privacy modes).
  }
}

export function getMessages(locale: Locale): Messages {
  return DICTIONARIES[locale] ?? en
}

export function formatNumber(value: number, locale: Locale = DEFAULT_LOCALE): string {
  return value.toLocaleString(locale)
}

export function formatByteSize(bytes: number, locale: Locale = DEFAULT_LOCALE): string {
  if (bytes < 1024) return `${formatNumber(bytes, locale)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * Resolves a human-readable label for a `MetadataField` by normalizing embedded prefixes
 * (`pdf.jpeg.1.`, `s2.`, `png.0.`) and trailing numeric suffixes (`.0`, `.1`) before consulting
 * `m.metadataLabels`, falling back to `field.label` for dynamic/custom tag names.
 */
export function translateMetadataLabel(m: Messages, field: MetadataField): string {
  const direct = m.metadataLabels[field.id]
  if (direct) return direct

  let normalized = field.id
    .replace(/^pdf\.jpeg\.\d+\./, '')
    .replace(/^s\d+\./, '')
    .replace(/^(?:png|webp)\.\d+\./, '')
    .replace(/^pdf\.xmp\d+\./, '')
    .replace(/^pdf\.(?=xmp\.)/, '')

  const afterContainerPrefix = m.metadataLabels[normalized]
  if (afterContainerPrefix) return afterContainerPrefix

  normalized = normalized.replace(/\.\d+$/, '')
  return m.metadataLabels[normalized] ?? field.label
}

export type { LocaleDirection, Messages }
