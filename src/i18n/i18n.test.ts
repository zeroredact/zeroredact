import { describe, expect, it } from 'vitest'
import type { Messages } from './types'
import {
  DEFAULT_LOCALE,
  formatByteSize,
  getMessages,
  resolveInitialLocale,
  resolveLocaleTag,
  translateMetadataLabel,
} from './index'
import { en } from './messages/en'

describe('i18n zero-dependency layer', () => {
  it('matches exact and BCP-47 primary locale tags and rejects unsupported tags', () => {
    expect(resolveLocaleTag('en')).toBe('en')
    expect(resolveLocaleTag('en-US')).toBe('en')
    expect(resolveLocaleTag('EN_ca')).toBe('en')
    expect(resolveLocaleTag('fr-FR')).toBeNull()
    expect(resolveLocaleTag('')).toBeNull()
    expect(resolveLocaleTag(undefined)).toBeNull()
  })

  it('resolves initial locale safely from storage, navigator.languages, or fallback', () => {
    const mockStorage = {
      getItem: (key: string) => (key === 'zero-redact.locale' ? 'en-GB' : null),
    }
    expect(resolveInitialLocale({ storage: mockStorage, languages: ['fr-FR'] })).toBe('en')

    expect(
      resolveInitialLocale({
        storage: { getItem: () => 'ja-JP' },
        languages: ['de-DE', 'en-AU'],
      }),
    ).toBe('en')

    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
    }
    expect(resolveInitialLocale({ storage: throwingStorage, languages: ['es-ES'] })).toBe(
      DEFAULT_LOCALE,
    )
  })

  it('translates known and prefixed MetadataField IDs and falls back cleanly for dynamic tags', () => {
    const m = getMessages('en')

    expect(
      translateMetadataLabel(m, {
        id: 'exif.gps',
        category: 'location',
        label: 'Raw fallback',
        value: '37.7749° N, 122.4194° W',
      }),
    ).toBe('GPS Coordinates')

    expect(
      translateMetadataLabel(m, {
        id: 'pdf.jpeg.2.exif.Model',
        category: 'device',
        label: 'Raw fallback',
        value: 'iPhone 16 Pro',
      }),
    ).toBe('Camera Model')

    expect(
      translateMetadataLabel(m, {
        id: 's1.xmp.creator',
        category: 'author',
        label: 'Raw fallback',
        value: 'Alex',
      }),
    ).toBe('XMP Creator')

    expect(
      translateMetadataLabel(m, {
        id: 'pdf.uri.3',
        category: 'annotations',
        label: 'Raw fallback',
        value: 'https://example.test',
      }),
    ).toBe('External Link (/URI)')

    expect(
      translateMetadataLabel(m, {
        id: 'png.tEXt.0',
        category: 'document',
        label: 'PNG CustomKeyword',
        value: 'custom value',
      }),
    ).toBe('PNG CustomKeyword')
  })

  it('formats byte sizes consistently and maintains compile-time Messages parity', () => {
    expect(formatByteSize(512, 'en')).toBe('512 B')
    expect(formatByteSize(2048, 'en')).toBe('2.0 KB')
    expect(formatByteSize(2 * 1024 * 1024, 'en')).toBe('2.00 MB')

    // Compile-time check proving `en` satisfies `Messages` without `any`
    const typedCheck: Messages = en
    expect(typedCheck.common.brandName).toBe('ZeroRedact')
  })
})
