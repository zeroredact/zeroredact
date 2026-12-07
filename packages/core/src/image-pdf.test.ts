import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { buildImagePdf } from './image-pdf.js'
import { hasPdfTextLayer, inspectPdf } from './inspect-pdf.js'
import { buildJpeg } from './test-fixtures.js'

describe('buildImagePdf', () => {
  it('builds one page per image at exact point dimensions', async () => {
    const bytes = await buildImagePdf([
      { jpeg: buildJpeg(), widthPt: 595, heightPt: 842 },
      { jpeg: buildJpeg(), widthPt: 842, heightPt: 595 },
    ])
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(2)
    expect(doc.getPage(0).getSize()).toEqual({ width: 595, height: 842 })
    expect(doc.getPage(1).getSize()).toEqual({ width: 842, height: 595 })
  })

  it('contains zero text layer, zero metadata, and passes inspectPdf', async () => {
    const bytes = await buildImagePdf([{ jpeg: buildJpeg(), widthPt: 300, heightPt: 200 }])
    expect(inspectPdf(bytes)).toEqual({ ok: true })
    expect(hasPdfTextLayer(bytes)).toBe(false)
    const text = Buffer.from(bytes).toString('latin1')
    expect(text).not.toContain('/BaseFont')
    expect(text).not.toContain('/Type /Font')
    expect(text).not.toContain('/Annots')
    expect(text).not.toContain('/Producer')
  })
})
