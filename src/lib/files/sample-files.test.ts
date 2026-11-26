import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { inspectImage, sniffMime } from './inspect-image'
import { inspectPdf } from './inspect-pdf'
import { processFile } from './process-file'
import {
  SAMPLE_DIRTY_PDF_NAME,
  SAMPLE_DIRTY_PHOTO_NAME,
  buildSampleExifPayload,
  createSampleDirtyPdf,
  createSampleDirtyPhoto,
} from './sample-files'
import { stripJpegMetadata } from './strip-jpeg'

describe('sample-files', () => {
  it('createSampleDirtyPhoto builds a valid dirty JPEG with exact iPhone 16 Pro EXIF, GPS 37.7749° N / 122.4194° W, and COM comment', async () => {
    const file = await createSampleDirtyPhoto()
    expect(file.name).toBe(SAMPLE_DIRTY_PHOTO_NAME)
    const bytes = new Uint8Array(await file.arrayBuffer())
    expect(sniffMime(bytes)).toBe('image/jpeg')
    expect(inspectImage(bytes, 'image/jpeg')).toEqual({
      ok: false,
      reason: 'metadata',
      detail: 'exif',
    })

    // Verify exact TIFF big-endian IFD structure and GPS rational math
    const payload = new Uint8Array(buildSampleExifPayload())
    const text = new TextDecoder('latin1').decode(payload)
    expect(text).toContain('Exif\0\0MM')
    expect(text).toContain('Apple')
    expect(text).toContain('iPhone 16 Pro')
    expect(text).toContain('iOS 19.2')
    expect(text).toContain('Alex Rivera')
    expect(text).toContain('2026:11:14 09:42:18')

    // Walk IFD0 -> GPS IFD (0x8825) to verify exact 37.7749 N, 122.4194 W encoding
    const tiff = payload.subarray(6)
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
    expect(view.getUint16(2, false)).toBe(0x002a)
    const ifd0Offset = view.getUint32(4, false)
    const ifd0Count = view.getUint16(ifd0Offset, false)
    let gpsIfdOffset = 0
    for (let i = 0; i < ifd0Count; i++) {
      const entryAt = ifd0Offset + 2 + i * 12
      if (view.getUint16(entryAt, false) === 0x8825) {
        gpsIfdOffset = view.getUint32(entryAt + 8, false)
      }
    }
    expect(gpsIfdOffset).toBeGreaterThan(0)

    const gpsCount = view.getUint16(gpsIfdOffset, false)
    const readDms = (valOffset: number) => {
      const deg = view.getUint32(valOffset, false) / view.getUint32(valOffset + 4, false)
      const min = view.getUint32(valOffset + 8, false) / view.getUint32(valOffset + 12, false)
      const sec = view.getUint32(valOffset + 16, false) / view.getUint32(valOffset + 20, false)
      return deg + min / 60 + sec / 3600
    }
    let lat = 0
    let lon = 0
    for (let i = 0; i < gpsCount; i++) {
      const entryAt = gpsIfdOffset + 2 + i * 12
      const tag = view.getUint16(entryAt, false)
      if (tag === 0x0002) lat = readDms(view.getUint32(entryAt + 8, false))
      if (tag === 0x0004) lon = readDms(view.getUint32(entryAt + 8, false))
    }
    expect(lat).toBeCloseTo(37.7749, 6)
    expect(lon).toBeCloseTo(122.4194, 6)

    // Verify lossless stripJpegMetadata cleans the sample photo completely
    const stripped = stripJpegMetadata(bytes)!
    expect(stripped).not.toBeNull()
    expect(inspectImage(stripped, 'image/jpeg')).toEqual({ ok: true })
  })

  it('createSampleDirtyPdf builds a 2-page dirty PDF with Info, XMP, URI, and embedded GPS JPEG that scrubs cleanly', async () => {
    const file = await createSampleDirtyPdf()
    expect(file.name).toBe(SAMPLE_DIRTY_PDF_NAME)
    const bytes = new Uint8Array(await file.arrayBuffer())
    expect(sniffMime(bytes)).toBe('application/pdf')
    expect(inspectPdf(bytes).ok).toBe(false)

    const raw = Buffer.from(bytes).toString('latin1')
    expect(raw).toContain('Alex Rivera')
    expect(raw).toContain('Exif')
    expect(raw).toContain('https://banking.example.test/statements/4491-8820-3917')

    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(2)

    const scrubbed = await processFile(file)
    expect(scrubbed.ok).toBe(true)
    if (!scrubbed.ok) return
    expect(scrubbed.pageCount).toBe(2)
    expect(scrubbed.after.inspection).toEqual({ ok: true })
    expect(scrubbed.after.textLayerStatus).toBe('preserved_unredacted')
    expect(Buffer.from(scrubbed.bytes).toString('latin1')).not.toContain('Exif')
  })
})
