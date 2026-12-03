export type PdfTextSpan = {
  page: number
  str: string
  x: number
  y: number
  width: number
  height: number
  pageWidth: number
  pageHeight: number
}

export type ParsedAttachment = {
  id: string
  kind: 'image' | 'pdf' | 'document'
  name: string
  mimeType: string
  sizeBytes: number
  /** Base64 image data URL for image attachments (or scanned PDF fallback). */
  imageDataUrl?: string
  /** Rendered page images for scanned/image-only PDFs. */
  scannedPageImages?: string[]
  /** Extracted text content for PDFs and text/code/docx documents. */
  textContent?: string
  /** Raw PDF base64 (for PDFs <= 2.4 MB) so backend edit_pdf can modify the real file. */
  pdfBase64?: string
  /** Exact PDF coordinate spans for selectable-text PDFs. */
  textSpans?: PdfTextSpan[]
  pageCount?: number
  truncated?: boolean
  /** Original raw file Blob for local IndexedDB persistence and in-page viewing. */
  blob: Blob
}

const MAX_PDF_CHARS = 180_000
const MAX_DOC_CHARS = 180_000
const MAX_IMAGE_DATA_URL_LEN = 1_400_000
const MAX_SCANNED_PAGES = 3

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'xml',
  'yaml',
  'yml',
  'log',
  'tex',
  'py',
  'js',
  'jsx',
  'ts',
  'tsx',
  'html',
  'htm',
  'css',
  'sql',
  'sh',
  'env',
])

function makeId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function isSupportedUploadFile(file: File): boolean {
  const lower = file.name.toLowerCase()
  const ext = lower.includes('.') ? lower.split('.').pop() ?? '' : ''
  if (file.type.startsWith('image/')) return true
  if (file.type === 'application/pdf' || ext === 'pdf') return true
  if (
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    return true
  }
  if (file.type.startsWith('text/') || file.type === 'application/json') return true
  return TEXT_EXTENSIONS.has(ext)
}

export async function compressImageToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read image.'))
    reader.onload = () => {
      const rawUrl = String(reader.result)
      const img = new window.Image()
      img.onerror = () => resolve(rawUrl)
      img.onload = () => {
        const tryEncode = (maxSide: number, quality: number): string => {
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
          const w = Math.max(1, Math.round(img.width * scale))
          const h = Math.max(1, Math.round(img.height * scale))
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext('2d')
          if (!ctx) return rawUrl
          ctx.drawImage(img, 0, 0, w, h)
          return canvas.toDataURL('image/jpeg', quality)
        }

        let out = tryEncode(1400, 0.85)
        if (out.length > MAX_IMAGE_DATA_URL_LEN) out = tryEncode(1200, 0.76)
        if (out.length > MAX_IMAGE_DATA_URL_LEN) out = tryEncode(960, 0.68)
        resolve(out)
      }
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  })
}

async function parsePdfFile(
  file: File,
  onProgress?: (status: string) => void,
): Promise<ParsedAttachment> {
  onProgress?.(`Loading ${file.name}…`)
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'

  const buffer = await file.arrayBuffer()
  const uint8 = new Uint8Array(buffer)
  let pdfBase64: string | undefined
  if (uint8.byteLength <= 2_400_000) {
    let binary = ''
    const chunkSize = 0x8000
    for (let i = 0; i < uint8.length; i += chunkSize) {
      binary += String.fromCharCode(...uint8.subarray(i, i + chunkSize))
    }
    pdfBase64 = btoa(binary)
  }

  const loadingTask = pdfjs.getDocument({ data: uint8 })
  const pdf = await loadingTask.promise
  const pageCount = pdf.numPages

  const pageTexts: string[] = []
  const textSpans: PdfTextSpan[] = []
  let totalChars = 0
  let truncated = false

  for (let p = 1; p <= pageCount; p++) {
    onProgress?.(`Reading PDF (${p}/${pageCount})…`)
    const page = await pdf.getPage(p)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const lineItems: string[] = []
    for (const item of content.items) {
      if (!('str' in item) || !item.str) continue
      lineItems.push(item.str)
      if (textSpans.length < 1500 && item.str.trim()) {
        const tx = item.transform
        const fontHeight = Math.max(8, Math.hypot(tx[2], tx[3]) || item.height || 10)
        textSpans.push({
          page: p,
          str: item.str,
          x: tx[4],
          y: tx[5],
          width: Math.max(6, item.width || item.str.length * fontHeight * 0.5),
          height: fontHeight,
          pageWidth: viewport.width,
          pageHeight: viewport.height,
        })
      }
    }
    const pageText = lineItems.join(' ').replace(/\s+/g, ' ').trim()
    if (pageText) {
      const block = `[Page ${p}]\n${pageText}`
      if (totalChars + block.length > MAX_PDF_CHARS) {
        const remaining = Math.max(0, MAX_PDF_CHARS - totalChars)
        if (remaining > 80) pageTexts.push(block.slice(0, remaining))
        truncated = true
        break
      }
      pageTexts.push(block)
      totalChars += block.length
    }
  }

  const combinedText = pageTexts.join('\n\n')
  const avgCharsPerPage = pageCount > 0 ? combinedText.length / pageCount : 0
  let scannedPageImages: string[] | undefined

  // If the PDF appears scanned or image-based (very little extractable text), render key pages + run high-res OCR for exact word coordinates
  if (avgCharsPerPage < 50 && pageCount > 0) {
    const pagesToRender = Math.min(pageCount, 4)
    scannedPageImages = []
    const ocrCanvases: Array<{
      page: number
      canvas: HTMLCanvasElement
      pageWidth: number
      pageHeight: number
    }> = []

    for (let p = 1; p <= pagesToRender; p++) {
      onProgress?.(`Rendering scanned page ${p}/${pagesToRender}…`)
      const page = await pdf.getPage(p)
      const baseViewport = page.getViewport({ scale: 1 })
      // High-res temporary canvas (up to 2200px) for crisp OCR on small CAD title blocks
      const ocrScale = Math.min(3.0, 2200 / Math.max(baseViewport.width, baseViewport.height))
      const ocrViewport = page.getViewport({ scale: ocrScale })
      const ocrCanvas = document.createElement('canvas')
      ocrCanvas.width = Math.max(1, Math.round(ocrViewport.width))
      ocrCanvas.height = Math.max(1, Math.round(ocrViewport.height))
      const ocrCtx = ocrCanvas.getContext('2d')
      if (ocrCtx) {
        await page.render({ canvas: ocrCanvas, canvasContext: ocrCtx, viewport: ocrViewport }).promise
        ocrCanvases.push({
          page: p,
          canvas: ocrCanvas,
          pageWidth: baseViewport.width,
          pageHeight: baseViewport.height,
        })

        // Downscaled JPEG (max 1200px) for compact network payload to vision model
        const previewScale = Math.min(1, 1200 / Math.max(ocrCanvas.width, ocrCanvas.height))
        const prevCanvas = document.createElement('canvas')
        prevCanvas.width = Math.max(1, Math.round(ocrCanvas.width * previewScale))
        prevCanvas.height = Math.max(1, Math.round(ocrCanvas.height * previewScale))
        const prevCtx = prevCanvas.getContext('2d')
        if (prevCtx) {
          prevCtx.drawImage(ocrCanvas, 0, 0, prevCanvas.width, prevCanvas.height)
          const jpegUrl = prevCanvas.toDataURL('image/jpeg', 0.78)
          if (jpegUrl.length <= 900_000) {
            scannedPageImages.push(jpegUrl)
          }
        }
      }
    }

    if (ocrCanvases.length > 0) {
      try {
        const { createWorker } = await import('tesseract.js')
        const worker = await createWorker('eng')
        try {
          for (const item of ocrCanvases) {
            onProgress?.(`Running OCR on page ${item.page}/${ocrCanvases.length}…`)
            const { data } = await worker.recognize(item.canvas, {}, { blocks: true })
            const pageOcrText = (data.text || '').replace(/\s+/g, ' ').trim()
            if (pageOcrText) {
              pageTexts.push(`[Page ${item.page} (OCR)]\n${pageOcrText}`)
            }
            const words =
              data.blocks?.flatMap((b) =>
                b.paragraphs.flatMap((par) => par.lines.flatMap((ln) => ln.words)),
              ) ?? []
            for (const w of words) {
              if (!w.text?.trim() || textSpans.length >= 2500) continue
              const { x0, y0, x1, y1 } = w.bbox
              const pdfX = (x0 / item.canvas.width) * item.pageWidth
              const pdfW = ((x1 - x0) / item.canvas.width) * item.pageWidth
              const pdfH = ((y1 - y0) / item.canvas.height) * item.pageHeight
              const pdfY = item.pageHeight * (1 - y1 / item.canvas.height)
              textSpans.push({
                page: item.page,
                str: w.text.trim(),
                x: pdfX,
                y: pdfY,
                width: Math.max(4, pdfW),
                height: Math.max(6, pdfH),
                pageWidth: item.pageWidth,
                pageHeight: item.pageHeight,
              })
            }
          }
        } finally {
          await worker.terminate()
        }
      } catch {
        // If OCR fails offline, vision page captures still remain attached
      }
    }
  }

  const finalCombinedText = pageTexts.join('\n\n')

  return {
    id: makeId(),
    kind: 'pdf',
    name: file.name,
    mimeType: 'application/pdf',
    sizeBytes: file.size,
    pageCount,
    pdfBase64,
    textSpans: textSpans.length > 0 ? textSpans : undefined,
    textContent:
      finalCombinedText ||
      `[Scanned PDF: ${file.name}, ${pageCount} pages. Visual page captures attached for inspection.]`,
    scannedPageImages: scannedPageImages?.length ? scannedPageImages : undefined,
    truncated,
    blob: file,
  }
}

export async function renderPdfDataUrlToImages(
  pdfDataUrl: string,
  maxPages = 4,
): Promise<string[]> {
  try {
    const base64 = pdfDataUrl.replace(/^data:application\/pdf;base64,/, '')
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    const pdfjs = await import('pdfjs-dist')
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'
    const pdf = await pdfjs.getDocument({ data: bytes }).promise
    const count = Math.min(pdf.numPages, maxPages)
    const images: string[] = []
    for (let p = 1; p <= count; p++) {
      const page = await pdf.getPage(p)
      const baseVp = page.getViewport({ scale: 1 })
      const scale = Math.min(2.0, 1200 / Math.max(baseVp.width, baseVp.height))
      const vp = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(vp.width))
      canvas.height = Math.max(1, Math.round(vp.height))
      const ctx = canvas.getContext('2d')
      if (ctx) {
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise
        const jpg = canvas.toDataURL('image/jpeg', 0.8)
        if (jpg.length <= 900_000) images.push(jpg)
      }
    }
    return images
  } catch {
    return []
  }
}

async function parseDocxFile(
  file: File,
  onProgress?: (status: string) => void,
): Promise<ParsedAttachment> {
  onProgress?.(`Extracting ${file.name}…`)
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  const docXml = await zip.file('word/document.xml')?.async('string')
  if (!docXml) {
    throw new Error('Could not read text from this DOCX file.')
  }
  const parser = new DOMParser()
  const xml = parser.parseFromString(docXml, 'application/xml')
  const paragraphs = Array.from(xml.getElementsByTagName('w:p'))
  const lines = paragraphs
    .map((p) =>
      Array.from(p.getElementsByTagName('w:t'))
        .map((t) => t.textContent ?? '')
        .join(''),
    )
    .map((l) => l.trim())
    .filter(Boolean)

  const fullText = lines.join('\n\n')
  const truncated = fullText.length > MAX_DOC_CHARS
  return {
    id: makeId(),
    kind: 'document',
    name: file.name,
    mimeType: file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sizeBytes: file.size,
    textContent: fullText.slice(0, MAX_DOC_CHARS),
    truncated,
    blob: file,
  }
}

export async function parseClientFile(
  file: File,
  onProgress?: (status: string) => void,
): Promise<ParsedAttachment> {
  const lower = file.name.toLowerCase()
  const ext = lower.includes('.') ? lower.split('.').pop() ?? '' : ''

  if (file.type.startsWith('image/')) {
    if (file.size > 20 * 1024 * 1024) {
      throw new Error('Image must be under 20 MB.')
    }
    onProgress?.(`Optimizing ${file.name}…`)
    const imageDataUrl = await compressImageToDataUrl(file)
    return {
      id: makeId(),
      kind: 'image',
      name: file.name || `image-${Date.now()}.jpg`,
      mimeType: file.type,
      sizeBytes: file.size,
      imageDataUrl,
      blob: file,
    }
  }

  if (file.type === 'application/pdf' || ext === 'pdf') {
    if (file.size > 40 * 1024 * 1024) {
      throw new Error('PDF must be under 40 MB.')
    }
    return parsePdfFile(file, onProgress)
  }

  if (
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    if (file.size > 25 * 1024 * 1024) {
      throw new Error('DOCX file must be under 25 MB.')
    }
    return parseDocxFile(file, onProgress)
  }

  if (isSupportedUploadFile(file)) {
    if (file.size > 10 * 1024 * 1024) {
      throw new Error('Text/code file must be under 10 MB.')
    }
    onProgress?.(`Reading ${file.name}…`)
    const text = await file.text()
    const truncated = text.length > MAX_DOC_CHARS
    return {
      id: makeId(),
      kind: 'document',
      name: file.name,
      mimeType: file.type || 'text/plain',
      sizeBytes: file.size,
      textContent: text.slice(0, MAX_DOC_CHARS),
      truncated,
      blob: file,
    }
  }

  throw new Error('Unsupported file type. Upload images, PDFs, DOCX, or text/code files.')
}
