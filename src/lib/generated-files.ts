import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import vm from 'vm'
import { jsPDF } from 'jspdf'
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import sharp from 'sharp'
import { mathjax } from 'mathjax-full/js/mathjax.js'
import { TeX } from 'mathjax-full/js/input/tex.js'
import { SVG } from 'mathjax-full/js/output/svg.js'
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js'
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js'
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js'

let activeFilesDir =
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
    ? path.join(os.tmpdir(), 'julius-files')
    : path.join(process.cwd(), '.julius-files')

let mathDocument: ReturnType<typeof mathjax.document> | null = null
let mathAdaptor: ReturnType<typeof liteAdaptor> | null = null

function getMathRenderer() {
  if (!mathDocument || !mathAdaptor) {
    mathAdaptor = liteAdaptor()
    RegisterHTMLHandler(mathAdaptor)
    const tex = new TeX({ packages: AllPackages })
    const svg = new SVG({ fontCache: 'none' })
    mathDocument = mathjax.document('', { InputJax: tex, OutputJax: svg })
  }
  return { doc: mathDocument, adaptor: mathAdaptor }
}

async function renderLatexToPng(latex: string): Promise<{
  data: Buffer
  widthPx: number
  heightPx: number
} | null> {
  try {
    const { doc, adaptor } = getMathRenderer()
    const node = doc.convert(latex.trim(), { display: true })
    let svgStr = adaptor.innerHTML(node)
    if (!svgStr.includes('<svg')) {
      const innerSvg = svgStr.match(/<svg[\s\S]*<\/svg>/)?.[0]
      if (!innerSvg) return null
      svgStr = innerSvg
    } else {
      svgStr = svgStr.match(/<svg[\s\S]*<\/svg>/)?.[0] ?? svgStr
    }
    svgStr = svgStr.replace(/currentColor/g, '#18181b')
    const { data, info } = await sharp(Buffer.from(svgStr), { density: 280 })
      .png()
      .toBuffer({ resolveWithObject: true })
    return { data, widthPx: info.width, heightPx: info.height }
  } catch {
    return null
  }
}

function cleanInlineLatex(expr: string): string {
  return expr
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
    .replace(/\\partial/g, 'd')
    .replace(/\\mathbb\{([A-Z])\}/g, '$1')
    .replace(/\\(?:mathbf|mathrm|text|boldsymbol|dot)\{([^}]+)\}/g, '$1')
    .replace(/\\cdot/g, '*')
    .replace(/\\times/g, 'x')
    .replace(/\\circ/g, ' o ')
    .replace(/\\dots|\\cdots/g, '...')
    .replace(/\\to|\\rightarrow/g, '->')
    .replace(/\\leq/g, '<=')
    .replace(/\\geq/g, '>=')
    .replace(/\\neq/g, '!=')
    .replace(/\\approx/g, '~')
    .replace(/\\infty/g, 'infinity')
    .replace(/\\det/g, 'det')
    .replace(/\\sin/g, 'sin')
    .replace(/\\cos/g, 'cos')
    .replace(/\\tan/g, 'tan')
    .replace(/\\log/g, 'log')
    .replace(/\\ln/g, 'ln')
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export async function renderMermaidToPng(
  code: string,
  title?: string,
): Promise<{
  data: Buffer
  widthPx: number
  heightPx: number
} | null> {
  // 1. Try Kroki Mermaid PNG service (fast, 4s timeout)
  try {
    const res = await fetch('https://kroki.io/mermaid/png', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: code,
      signal: AbortSignal.timeout(4000),
    })
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer())
      const meta = await sharp(buf).metadata()
      if (meta.width && meta.height) {
        return { data: buf, widthPx: meta.width, heightPx: meta.height }
      }
    }
  } catch {
    // Fall through to local SVG flowchart renderer
  }

  // 2. Local crisp SVG flowchart renderer (always works offline, 100% legible text)
  try {
    const nodes = new Map<string, string>()
    const edges: Array<{ from: string; to: string; label?: string }> = []
    for (const rawLine of code.split('\n')) {
      const line = rawLine.trim()
      if (!line || /^(flowchart|graph|subgraph|end|classDef|style)\b/i.test(line)) continue
      const edgeMatch = line.match(
        /^([A-Za-z0-9_]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?\s*--+>(?:\|([^|]+)\|)?\s*([A-Za-z0-9_]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?/,
      )
      if (edgeMatch) {
        const [, id1, l1a, l1b, l1c, eLabel, id2, l2a, l2b, l2c] = edgeMatch
        if (!nodes.has(id1)) nodes.set(id1, (l1a || l1b || l1c || id1).replace(/^"|"$/g, ''))
        if (!nodes.has(id2)) nodes.set(id2, (l2a || l2b || l2c || id2).replace(/^"|"$/g, ''))
        edges.push({ from: id1, to: id2, label: eLabel?.trim() })
      }
    }
    const list = Array.from(nodes.entries()).slice(0, 14)
    if (list.length === 0) return null

    const boxW = 460
    const boxH = 52
    const gap = 36
    const padX = 40
    const titleOffset = title ? 46 : 0
    const padTop = 28 + titleOffset
    const svgW = boxW + padX * 2
    const svgH = padTop + 28 + list.length * boxH + (list.length - 1) * gap

    const pos = new Map<string, number>()
    list.forEach(([id], idx) => pos.set(id, idx))

    const titleSvg = title
      ? `<text x="${svgW / 2}" y="36" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="18" font-weight="700" fill="#18181b">${escapeXml(title.slice(0, 56))}</text>`
      : ''

    const boxesSvg = list
      .map(([, label], idx) => {
        const y = padTop + idx * (boxH + gap)
        const clean = label.trim()
        const mid = clean.length > 44 ? clean.lastIndexOf(' ', 44) : -1
        const line1 = mid > 0 ? clean.slice(0, mid) : clean.slice(0, 52)
        const line2 = mid > 0 ? clean.slice(mid + 1, mid + 52) : ''
        const textSvg = line2
          ? `<text x="${svgW / 2}" y="${y + 22}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="13.5" font-weight="600" fill="#18181b">${escapeXml(line1)}</text>
             <text x="${svgW / 2}" y="${y + 39}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="13.5" font-weight="600" fill="#18181b">${escapeXml(line2)}</text>`
          : `<text x="${svgW / 2}" y="${y + 31}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="14" font-weight="600" fill="#18181b">${escapeXml(line1)}</text>`

        const nextEdge = edges.find((e) => pos.get(e.from) === idx && pos.get(e.to) === idx + 1)
        const arrow =
          idx < list.length - 1
            ? `<line x1="${svgW / 2}" y1="${y + boxH}" x2="${svgW / 2}" y2="${y + boxH + gap - 5}" stroke="#64646b" stroke-width="2" />
               <polygon points="${svgW / 2 - 5},${y + boxH + gap - 9} ${svgW / 2 + 5},${y + boxH + gap - 9} ${svgW / 2},${y + boxH + gap}" fill="#64646b" />
               ${
                 nextEdge?.label
                   ? `<rect x="${svgW / 2 + 8}" y="${y + boxH + gap / 2 - 10}" width="${Math.min(120, nextEdge.label.length * 7 + 14)}" height="18" rx="4" fill="#f1efe9" />
                      <text x="${svgW / 2 + 15}" y="${y + boxH + gap / 2 + 3}" font-family="Helvetica, Arial, sans-serif" font-size="11" fill="#4b4b52">${escapeXml(nextEdge.label.slice(0, 16))}</text>`
                   : ''
               }`
            : ''
        return `
          <rect x="${padX}" y="${y}" width="${boxW}" height="${boxH}" rx="12" fill="#faf9f6" stroke="#c8b896" stroke-width="2" />
          ${textSvg}
          ${arrow}
        `
      })
      .join('\n')

    const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}"><rect width="100%" height="100%" fill="#ffffff"/>${titleSvg}${boxesSvg}</svg>`
    const { data, info } = await sharp(Buffer.from(svgStr), { density: 220 })
      .png()
      .toBuffer({ resolveWithObject: true })
    return { data, widthPx: info.width, heightPx: info.height }
  } catch {
    return null
  }
}

export async function saveDiagramPng(
  code: string,
  title?: string,
): Promise<{ storedName: string; dataUrl: string }> {
  // 1. Try Kroki Mermaid PNG service (fast, 4s timeout)
  try {
    const res = await fetch('https://kroki.io/mermaid/png', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: code,
      signal: AbortSignal.timeout(4000),
    })
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer())
      const meta = await sharp(buf).metadata()
      if (meta.width && meta.height) {
        const storedName = await saveGeneratedImage(buf, 'png')
        return {
          storedName,
          dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
        }
      }
    }
  } catch {
    // Fall through to local vector SVG flowchart renderer
  }

  // 2. Local crisp vector SVG flowchart (never depends on server system fonts)
  const svgStr = buildLocalFlowchartSvg(code, title)
  if (!svgStr) {
    throw new Error('Could not render diagram.')
  }
  const svgBuf = Buffer.from(svgStr, 'utf8')
  const storedName = await saveGeneratedImage(svgBuf, 'svg')
  return {
    storedName,
    dataUrl: `data:image/svg+xml;base64,${svgBuf.toString('base64')}`,
  }
}

function buildLocalFlowchartSvg(code: string, title?: string): string | null {
  try {
    const nodes = new Map<string, string>()
    const edges: Array<{ from: string; to: string; label?: string }> = []
    for (const rawLine of code.split('\n')) {
      const line = rawLine.trim()
      if (!line || /^(flowchart|graph|subgraph|end|classDef|style)\b/i.test(line)) continue
      const edgeMatch = line.match(
        /^([A-Za-z0-9_]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?\s*--+>(?:\|([^|]+)\|)?\s*([A-Za-z0-9_]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?/,
      )
      if (edgeMatch) {
        const [, id1, l1a, l1b, l1c, eLabel, id2, l2a, l2b, l2c] = edgeMatch
        if (!nodes.has(id1)) nodes.set(id1, (l1a || l1b || l1c || id1).replace(/^"|"$/g, ''))
        if (!nodes.has(id2)) nodes.set(id2, (l2a || l2b || l2c || id2).replace(/^"|"$/g, ''))
        edges.push({ from: id1, to: id2, label: eLabel?.trim() })
      }
    }
    const list = Array.from(nodes.entries()).slice(0, 14)
    if (list.length === 0) return null

    const boxW = 460
    const boxH = 52
    const gap = 36
    const padX = 40
    const titleOffset = title ? 46 : 0
    const padTop = 28 + titleOffset
    const svgW = boxW + padX * 2
    const svgH = padTop + 28 + list.length * boxH + (list.length - 1) * gap

    const pos = new Map<string, number>()
    list.forEach(([id], idx) => pos.set(id, idx))

    const titleSvg = title
      ? `<text x="${svgW / 2}" y="36" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif" font-size="18" font-weight="700" fill="#18181b">${escapeXml(title.slice(0, 56))}</text>`
      : ''

    const boxesSvg = list
      .map(([, label], idx) => {
        const y = padTop + idx * (boxH + gap)
        const clean = label.trim()
        const mid = clean.length > 44 ? clean.lastIndexOf(' ', 44) : -1
        const line1 = mid > 0 ? clean.slice(0, mid) : clean.slice(0, 52)
        const line2 = mid > 0 ? clean.slice(mid + 1, mid + 52) : ''
        const textSvg = line2
          ? `<text x="${svgW / 2}" y="${y + 22}" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif" font-size="13.5" font-weight="600" fill="#18181b">${escapeXml(line1)}</text>
             <text x="${svgW / 2}" y="${y + 39}" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif" font-size="13.5" font-weight="600" fill="#18181b">${escapeXml(line2)}</text>`
          : `<text x="${svgW / 2}" y="${y + 31}" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif" font-size="14" font-weight="600" fill="#18181b">${escapeXml(line1)}</text>`

        const nextEdge = edges.find((e) => pos.get(e.from) === idx && pos.get(e.to) === idx + 1)
        const arrow =
          idx < list.length - 1
            ? `<line x1="${svgW / 2}" y1="${y + boxH}" x2="${svgW / 2}" y2="${y + boxH + gap - 5}" stroke="#64646b" stroke-width="2" />
               <polygon points="${svgW / 2 - 5},${y + boxH + gap - 9} ${svgW / 2 + 5},${y + boxH + gap - 9} ${svgW / 2},${y + boxH + gap}" fill="#64646b" />
               ${
                 nextEdge?.label
                   ? `<rect x="${svgW / 2 + 8}" y="${y + boxH + gap / 2 - 10}" width="${Math.min(120, nextEdge.label.length * 7 + 14)}" height="18" rx="4" fill="#f1efe9" />
                      <text x="${svgW / 2 + 15}" y="${y + boxH + gap / 2 + 3}" font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif" font-size="11" fill="#4b4b52">${escapeXml(nextEdge.label.slice(0, 16))}</text>`
                   : ''
               }`
            : ''
        return `
          <rect x="${padX}" y="${y}" width="${boxW}" height="${boxH}" rx="12" fill="#faf9f6" stroke="#c8b896" stroke-width="2" />
          ${textSvg}
          ${arrow}
        `
      })
      .join('\n')

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}"><rect width="100%" height="100%" fill="#ffffff"/>${titleSvg}${boxesSvg}</svg>`
  } catch {
    return null
  }
}

async function ensureDir(): Promise<string> {
  try {
    await fs.mkdir(activeFilesDir, { recursive: true })
    return activeFilesDir
  } catch {
    activeFilesDir = path.join(os.tmpdir(), 'julius-files')
    await fs.mkdir(activeFilesDir, { recursive: true })
    return activeFilesDir
  }
}

export function isSafeFilename(name: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(name) && !name.includes('..')
}

export function getStoredFilePath(name: string): string {
  return path.join(activeFilesDir, name)
}

export async function saveGeneratedImage(
  data: string | Buffer,
  ext: 'png' | 'jpg' | 'webp' | 'svg' = 'png',
): Promise<string> {
  const dir = await ensureDir()
  const buffer =
    typeof data === 'string'
      ? Buffer.from(data.replace(/^data:image\/\w+;base64,/, ''), 'base64')
      : data
  const filename = `img-${crypto.randomUUID().slice(0, 8)}.${ext}`
  await fs.writeFile(path.join(dir, filename), buffer)
  return filename
}

export type PdfSection = {
  heading?: string
  body: string
}

function sanitizePdfText(input: string): string {
  const withInlineMath = (input || '')
    .replace(/\$(?!\$)([^$\n]+?)\$/g, (_m, inner: string) => cleanInlineLatex(inner))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, inner: string) => cleanInlineLatex(inner))
  return withInlineMath
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/[━─═┄┅┈┉]+/g, '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/•/g, '-')
    .replace(/…/g, '...')
    .replace(/→/g, '->')
    .replace(/≠/g, '!=')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/×/g, 'x')
    .replace(/ℝ/g, 'R')
    .replace(/∂/g, 'd')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, ' ')
    .replace(/^\s*PAGE\s+\d+\s*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function createPdfFile(input: {
  filename?: string
  title: string
  subtitle?: string
  sections: PdfSection[]
}): Promise<{
  storedName: string
  displayName: string
  pageCount: number
  sectionCount: number
  equationCount: number
  diagramCount: number
  charCount: number
  dataUrl: string
}> {
  const dir = await ensureDir()
  const nonEmptySections = (input.sections ?? []).filter(
    (s) => (s.heading && s.heading.trim()) || (s.body && s.body.trim()),
  )
  const totalChars = nonEmptySections.reduce(
    (sum, s) => sum + (s.heading?.length ?? 0) + (s.body?.length ?? 0),
    0,
  )
  if (nonEmptySections.length === 0 || totalChars < 40) {
    throw new Error('PDF sections are empty. Provide full structured sections.')
  }

  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 52
  const maxWidth = pageWidth - margin * 2
  let y = 60

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 54) {
      doc.addPage()
      y = 56
    }
  }

  // Title
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.setTextColor(24, 24, 27)
  const cleanTitle = sanitizePdfText(input.title || 'Julius Document') || 'Julius Document'
  const titleLines = doc.splitTextToSize(cleanTitle, maxWidth) as string[]
  ensureSpace(titleLines.length * 24 + 12)
  doc.text(titleLines, margin, y)
  y += titleLines.length * 24 + 4

  const cleanSub = sanitizePdfText(input.subtitle || '')
  if (cleanSub) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(11)
    doc.setTextColor(100, 100, 107)
    const subLines = doc.splitTextToSize(cleanSub, maxWidth) as string[]
    ensureSpace(subLines.length * 16 + 10)
    doc.text(subLines, margin, y)
    y += subLines.length * 16 + 6
  }

  // Divider
  doc.setDrawColor(200, 184, 150)
  doc.setLineWidth(1.2)
  doc.line(margin, y, pageWidth - margin, y)
  y += 22

  let equationCount = 0
  let diagramCount = 0

  // Sections (split display math $$...$$ and \[...\] blocks into high-DPI equation PNGs)
  for (const section of nonEmptySections) {
    const cleanHeading = sanitizePdfText(section.heading || '')
    if (cleanHeading) {
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(13)
      doc.setTextColor(24, 24, 27)
      const hLines = doc.splitTextToSize(cleanHeading, maxWidth) as string[]
      ensureSpace(hLines.length * 18 + 20)
      doc.text(hLines, margin, y)
      y += hLines.length * 18 + 6
    }

    const rawBody = section.body || ''
    const segments = rawBody.split(/(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|```mermaid[\s\S]+?```)/g)

    for (const seg of segments) {
      const trimmedSeg = seg.trim()
      if (!trimmedSeg) continue

      if (trimmedSeg.startsWith('```mermaid') && trimmedSeg.endsWith('```')) {
        const mermaidCode = trimmedSeg.replace(/^```mermaid\s*\n?/, '').replace(/\n?```$/, '').trim()
        const rendered = await renderMermaidToPng(mermaidCode)
        if (rendered) {
          const scale = Math.min(0.45, (maxWidth - 24) / Math.max(1, rendered.widthPx))
          const drawW = Math.max(40, rendered.widthPx * scale)
          const drawH = Math.max(24, rendered.heightPx * scale)
          ensureSpace(drawH + 20)
          const xCentered = margin + (maxWidth - drawW) / 2
          doc.addImage(rendered.data, 'PNG', xCentered, y, drawW, drawH, undefined, 'FAST')
          y += drawH + 16
          diagramCount++
          continue
        }
      }

      if (
        (trimmedSeg.startsWith('$$') && trimmedSeg.endsWith('$$')) ||
        (trimmedSeg.startsWith('\\[') && trimmedSeg.endsWith('\\]'))
      ) {
        const latex = trimmedSeg.slice(2, -2).trim()
        const rendered = await renderLatexToPng(latex)
        if (rendered) {
          // Scale PNG cleanly to fit inside page margins (~0.32pt per px at 280 DPI, capped to maxWidth)
          const scale = Math.min(0.32, (maxWidth - 24) / Math.max(1, rendered.widthPx))
          const drawW = Math.max(24, rendered.widthPx * scale)
          const drawH = Math.max(16, rendered.heightPx * scale)
          ensureSpace(drawH + 20)
          const xCentered = margin + (maxWidth - drawW) / 2
          doc.addImage(rendered.data, 'PNG', xCentered, y, drawW, drawH, undefined, 'FAST')
          y += drawH + 16
          equationCount++
          continue
        }
      }

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(10.5)
      doc.setTextColor(45, 45, 50)
      const cleanBody = sanitizePdfText(trimmedSeg)
      const paragraphs = cleanBody.split('\n')
      for (const para of paragraphs) {
        const trimmed = para.trim()
        if (!trimmed) {
          y += 7
          continue
        }
        const lines = doc.splitTextToSize(trimmed, maxWidth) as string[]
        for (const line of lines) {
          ensureSpace(16)
          doc.text(line, margin, y)
          y += 15
        }
        y += 5
      }
    }
    y += 10
  }

  // Page numbers
  const totalPages = doc.getNumberOfPages()
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(134, 134, 139)
    doc.text(`Generated by Julius · Page ${p} of ${totalPages}`, margin, pageHeight - 28)
  }

  const baseSlug =
    (input.filename || input.title || 'julius-document')
      .toLowerCase()
      .replace(/\.pdf$/i, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'julius-document'

  const storedName = `${baseSlug}-${crypto.randomUUID().slice(0, 6)}.pdf`
  const displayName = `${baseSlug}.pdf`
  const arrayBuffer = doc.output('arraybuffer')
  const pdfBuffer = Buffer.from(arrayBuffer)
  await fs.writeFile(path.join(dir, storedName), pdfBuffer)

  return {
    storedName,
    displayName,
    pageCount: totalPages,
    sectionCount: nonEmptySections.length,
    equationCount,
    diagramCount,
    charCount: totalChars,
    dataUrl: `data:application/pdf;base64,${pdfBuffer.toString('base64')}`,
  }
}

export type PdfTextSpanInput = {
  page: number
  str: string
  x: number
  y: number
  width: number
  height: number
  pageWidth: number
  pageHeight: number
}

export type PdfBoxReplacement = {
  page?: number
  xPercent: number
  yPercent: number
  widthPercent: number
  heightPercent: number
  text: string
  fontSize?: number
  bold?: boolean
  align?: 'left' | 'center'
}

function normalizeOcrForMatch(str: string): string {
  return str
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/S/g, '5')
    .replace(/Z/g, '2')
    .replace(/B/g, '8')
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const nextDiag = prev[j]
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + cost)
      diag = nextDiag
    }
  }
  return prev[b.length]
}

function isFuzzyOcrMatch(candidate: string, needle: string): boolean {
  const cLower = candidate.trim().toLowerCase().replace(/\s+/g, ' ')
  const nLower = needle.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!nLower) return false
  if (cLower.includes(nLower)) return true

  const cNorm = normalizeOcrForMatch(candidate)
  const nNorm = normalizeOcrForMatch(needle)
  if (!nNorm || cNorm.length < Math.max(3, nNorm.length - 2)) return false
  if (cNorm.includes(nNorm)) return true

  const maxDist = nNorm.length >= 8 ? 2 : nNorm.length >= 5 ? 1 : 0
  if (maxDist === 0) return false
  return levenshtein(cNorm, nNorm) <= maxDist
}

/**
 * Transform a box from visible viewport coordinates (origin bottom-left in rotated viewport)
 * into raw PDF CropBox/MediaBox coordinates, accounting for /Rotate (0, 90, 180, 270).
 */
function drawReplacementInVisibleBox(options: {
  page: ReturnType<PDFDocument['getPages']>[number]
  vBoxX: number
  vBoxY: number
  vBoxW: number
  vBoxH: number
  viewportW: number
  viewportH: number
  text: string
  font: Awaited<ReturnType<PDFDocument['embedFont']>>
  explicitFontSize?: number
  align?: 'left' | 'center'
}) {
  const { page, vBoxX, vBoxY, vBoxW, vBoxH, viewportW, viewportH, text, font, explicitFontSize, align } =
    options
  const cb = page.getCropBox()
  const rot = ((page.getRotation().angle % 360) + 360) % 360

  const u0 = viewportW > 0 ? Math.max(0, Math.min(1, vBoxX / viewportW)) : 0
  const v0 = viewportH > 0 ? Math.max(0, Math.min(1, vBoxY / viewportH)) : 0
  const uw = viewportW > 0 ? Math.max(0.002, Math.min(1 - u0, vBoxW / viewportW)) : 0.1
  const vh = viewportH > 0 ? Math.max(0.002, Math.min(1 - v0, vBoxH / viewportH)) : 0.03

  // Compute physical box dimensions in visible space (points)
  const visPageW = rot === 90 || rot === 270 ? cb.height : cb.width
  const visPageH = rot === 90 || rot === 270 ? cb.width : cb.height
  const physW = uw * visPageW
  const physH = vh * visPageH

  // Match original cap-height cleanly (~0.72 * fontSize) and keep inside cell width
  let fontSize = explicitFontSize ?? Math.max(7, Math.min(20, physH * 0.88))
  let textW = font.widthOfTextAtSize(text, fontSize)
  while (textW > physW + 10 && fontSize > 6.5) {
    fontSize -= 0.5
    textW = font.widthOfTextAtSize(text, fontSize)
  }

  // Whiteout box: slight horizontal margin if replacement is wider, tight vertical margin to avoid clipping table borders
  const drawVisW = Math.max(physW + 3, textW + 4)
  const drawVisH = physH + 1
  const drawVisX =
    align === 'left'
      ? Math.max(0, u0 * visPageW - 1.5)
      : Math.max(0, u0 * visPageW + (physW - drawVisW) / 2)
  const drawVisY = Math.max(0, v0 * visPageH - 0.5)

  const textVisX =
    align === 'left'
      ? u0 * visPageW + 1
      : u0 * visPageW + (physW - textW) / 2
  const capHeight = fontSize * 0.72
  const textVisY = v0 * visPageH + Math.max(0.5, (physH - capHeight) / 2)

  const mapRectToRaw = (rx: number, ry: number, rw: number, rh: number) => {
    const nu0 = rx / visPageW
    const nv0 = ry / visPageH
    const nuw = rw / visPageW
    const nvh = rh / visPageH
    if (rot === 90) {
      return {
        x: cb.x + (1 - nv0 - nvh) * cb.width,
        y: cb.y + nu0 * cb.height,
        width: nvh * cb.width,
        height: nuw * cb.height,
      }
    }
    if (rot === 180) {
      return {
        x: cb.x + (1 - nu0 - nuw) * cb.width,
        y: cb.y + (1 - nv0 - nvh) * cb.height,
        width: nuw * cb.width,
        height: nvh * cb.height,
      }
    }
    if (rot === 270) {
      return {
        x: cb.x + nv0 * cb.width,
        y: cb.y + (1 - nu0 - nuw) * cb.height,
        width: nvh * cb.width,
        height: nuw * cb.height,
      }
    }
    return {
      x: cb.x + nu0 * cb.width,
      y: cb.y + nv0 * cb.height,
      width: nuw * cb.width,
      height: nvh * cb.height,
    }
  }

  const mapPointToRaw = (px: number, py: number) => {
    const nu = px / visPageW
    const nv = py / visPageH
    if (rot === 90) return { x: cb.x + (1 - nv) * cb.width, y: cb.y + nu * cb.height }
    if (rot === 180) return { x: cb.x + (1 - nu) * cb.width, y: cb.y + (1 - nv) * cb.height }
    if (rot === 270) return { x: cb.x + nv * cb.width, y: cb.y + (1 - nu) * cb.height }
    return { x: cb.x + nu * cb.width, y: cb.y + nv * cb.height }
  }

  const rawRect = mapRectToRaw(drawVisX, drawVisY, drawVisW, drawVisH)
  page.drawRectangle({
    ...rawRect,
    color: rgb(1, 1, 1),
  })

  const rawPt = mapPointToRaw(textVisX, textVisY)
  page.drawText(text, {
    x: rawPt.x,
    y: rawPt.y,
    size: fontSize,
    font,
    color: rgb(0.08, 0.08, 0.1),
    ...(rot !== 0 ? { rotate: degrees(rot) } : {}),
  })
}

export async function extractServerOcrSpansFromImages(
  pageImageDataUrls: string[],
  pages: ReturnType<PDFDocument['getPages']>,
): Promise<PdfTextSpanInput[]> {
  const spans: PdfTextSpanInput[] = []
  if (!pageImageDataUrls.length) return spans
  try {
    const { createWorker } = await import('tesseract.js')
    const worker = await createWorker('eng', 1, { cachePath: os.tmpdir() })
    try {
      for (let idx = 0; idx < Math.min(pageImageDataUrls.length, pages.length); idx++) {
        const dataUrl = pageImageDataUrls[idx]
        const page = pages[idx]
        if (!dataUrl || !page) continue
        const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '')
        const imgBuf = Buffer.from(b64, 'base64')
        const meta = await sharp(imgBuf).metadata()
        const imgW = meta.width || 1200
        const imgH = meta.height || 850
        const cb = page.getCropBox()
        const rot = ((page.getRotation().angle % 360) + 360) % 360
        const visW = rot === 90 || rot === 270 ? cb.height : cb.width
        const visH = rot === 90 || rot === 270 ? cb.width : cb.height

        const { data } = await worker.recognize(imgBuf, {}, { blocks: true })
        const words =
          data.blocks?.flatMap((b) =>
            b.paragraphs.flatMap((par) => par.lines.flatMap((ln) => ln.words)),
          ) ?? []
        for (const w of words) {
          if (!w.text?.trim() || spans.length >= 2500) continue
          const { x0, y0, x1, y1 } = w.bbox
          spans.push({
            page: idx + 1,
            str: w.text.trim(),
            x: (x0 / imgW) * visW,
            y: visH * (1 - y1 / imgH),
            width: Math.max(4, ((x1 - x0) / imgW) * visW),
            height: Math.max(6, ((y1 - y0) / imgH) * visH),
            pageWidth: visW,
            pageHeight: visH,
          })
        }
      }
    } finally {
      await worker.terminate()
    }
  } catch {
    // Graceful fallback if OCR worker unavailable
  }
  return spans
}

export async function editPdfFile(input: {
  pdfBase64: string
  filename?: string
  findText?: string
  replaceText?: string
  edits?: Array<{ findText: string; replaceText: string }>
  textSpans?: PdfTextSpanInput[]
  scannedPageImages?: string[]
  replacements?: PdfBoxReplacement[]
}): Promise<{
  storedName: string
  displayName: string
  pageCount: number
  editsApplied: number
  dataUrl: string
}> {
  const dir = await ensureDir()
  const rawBytes = Buffer.from(input.pdfBase64, 'base64')
  const pdfDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true })
  const pages = pdfDoc.getPages()
  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)

  let editsApplied = 0

  const findReplacePairs: Array<{ findText: string; replaceText: string }> = [
    ...(input.edits ?? []),
    ...(input.findText && input.replaceText !== undefined
      ? [{ findText: input.findText, replaceText: input.replaceText }]
      : []),
  ].filter((p) => p.findText.trim().length > 0)

  // Server-side OCR fallback if client textSpans are missing on a scanned PDF
  let activeSpans = input.textSpans ?? []
  if (
    findReplacePairs.length > 0 &&
    activeSpans.length === 0 &&
    input.scannedPageImages &&
    input.scannedPageImages.length > 0
  ) {
    activeSpans = await extractServerOcrSpansFromImages(input.scannedPageImages, pages)
  }

  // 1. Exact + OCR-tolerant single/multi-word span matching across ALL pages
  if (findReplacePairs.length > 0 && activeSpans.length > 0) {
    const spansByPage = new Map<number, PdfTextSpanInput[]>()
    for (const sp of activeSpans) {
      const list = spansByPage.get(sp.page) ?? []
      list.push(sp)
      spansByPage.set(sp.page, list)
    }

    for (const pair of findReplacePairs) {
      const matchedPageBoxes = new Map<
        number,
        { u: number; v: number; uw: number; vh: number; replaceText: string }
      >()

      for (let pageNum = 1; pageNum <= pages.length; pageNum++) {
        const page = pages[pageNum - 1]
        const pageSpans = spansByPage.get(pageNum) ?? []
        if (!page || pageSpans.length === 0) continue

        const sorted = [...pageSpans].sort((a, b) => {
          if (Math.abs(a.y - b.y) > Math.max(a.height, b.height) * 0.65) return b.y - a.y
          return a.x - b.x
        })

        const usedIndices = new Set<number>()
        for (let i = 0; i < sorted.length; i++) {
          if (usedIndices.has(i)) continue
          const startSpan = sorted[i]

          if (isFuzzyOcrMatch(startSpan.str, pair.findText)) {
            const finalText = startSpan.str.toLowerCase().includes(pair.findText.trim().toLowerCase())
              ? startSpan.str.replace(
                  new RegExp(pair.findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
                  pair.replaceText,
                )
              : pair.replaceText
            drawReplacementInVisibleBox({
              page,
              vBoxX: startSpan.x,
              vBoxY: startSpan.y,
              vBoxW: startSpan.width,
              vBoxH: startSpan.height,
              viewportW: startSpan.pageWidth,
              viewportH: startSpan.pageHeight,
              text: finalText,
              font: helvetica,
            })
            matchedPageBoxes.set(pageNum, {
              u: startSpan.x / startSpan.pageWidth,
              v: startSpan.y / startSpan.pageHeight,
              uw: startSpan.width / startSpan.pageWidth,
              vh: startSpan.height / startSpan.pageHeight,
              replaceText: finalText,
            })
            usedIndices.add(i)
            editsApplied++
            continue
          }

          // Multi-word span assembly along same horizontal line (handles "DAVID" + "JULIUS")
          let combined = startSpan.str.trim()
          let minX = startSpan.x
          let maxX = startSpan.x + startSpan.width
          let minY = startSpan.y
          let maxY = startSpan.y + startSpan.height
          const matchedIndices = [i]

          for (let j = i + 1; j < Math.min(sorted.length, i + 8); j++) {
            if (usedIndices.has(j)) break
            const nextSpan = sorted[j]
            if (Math.abs(nextSpan.y - startSpan.y) > Math.max(startSpan.height, nextSpan.height) * 0.9) {
              break
            }
            combined = `${combined} ${nextSpan.str.trim()}`.replace(/\s+/g, ' ')
            minX = Math.min(minX, nextSpan.x)
            maxX = Math.max(maxX, nextSpan.x + nextSpan.width)
            minY = Math.min(minY, nextSpan.y)
            maxY = Math.max(maxY, nextSpan.y + nextSpan.height)
            matchedIndices.push(j)

            if (isFuzzyOcrMatch(combined, pair.findText)) {
              drawReplacementInVisibleBox({
                page,
                vBoxX: minX,
                vBoxY: minY,
                vBoxW: maxX - minX,
                vBoxH: maxY - minY,
                viewportW: startSpan.pageWidth,
                viewportH: startSpan.pageHeight,
                text: pair.replaceText,
                font: helvetica,
              })
              matchedPageBoxes.set(pageNum, {
                u: minX / startSpan.pageWidth,
                v: minY / startSpan.pageHeight,
                uw: (maxX - minX) / startSpan.pageWidth,
                vh: (maxY - minY) / startSpan.pageHeight,
                replaceText: pair.replaceText,
              })
              for (const idx of matchedIndices) usedIndices.add(idx)
              editsApplied++
              break
            }
            if (combined.length > pair.findText.length + 22) break
          }
        }
      }

      // Cross-page template propagation: if uniform pages (e.g. 3 CAD sheets) matched on >=1 page
      // and OCR missed the exact string on another page, apply cleanly at the matched normalized region.
      if (matchedPageBoxes.size > 0 && matchedPageBoxes.size < pages.length) {
        const template = Array.from(matchedPageBoxes.values())[0]
        for (let pageNum = 1; pageNum <= pages.length; pageNum++) {
          if (matchedPageBoxes.has(pageNum)) continue
          const page = pages[pageNum - 1]
          if (!page) continue
          const cb = page.getCropBox()
          const rot = ((page.getRotation().angle % 360) + 360) % 360
          const visW = rot === 90 || rot === 270 ? cb.height : cb.width
          const visH = rot === 90 || rot === 270 ? cb.width : cb.height
          drawReplacementInVisibleBox({
            page,
            vBoxX: template.u * visW,
            vBoxY: template.v * visH,
            vBoxW: template.uw * visW,
            vBoxH: template.vh * visH,
            viewportW: visW,
            viewportH: visH,
            text: template.replaceText,
            font: helvetica,
          })
          editsApplied++
        }
      }
    }
  }

  // 2. Explicit coordinate box replacements (only used when no text-span edits matched, or when no findText/edits were provided)
  if (editsApplied === 0 || findReplacePairs.length === 0) {
    for (const rep of input.replacements ?? []) {
    const targetPages =
      typeof rep.page === 'number' && rep.page >= 1 && rep.page <= pages.length
        ? [pages[rep.page - 1]]
        : pages

    for (const page of targetPages) {
      const cb = page.getCropBox()
      const rot = ((page.getRotation().angle % 360) + 360) % 360
      const visW = rot === 90 || rot === 270 ? cb.height : cb.width
      const visH = rot === 90 || rot === 270 ? cb.width : cb.height
      const vBoxX = (Math.max(0, Math.min(100, rep.xPercent)) / 100) * visW
      const vBoxW = (Math.max(1, Math.min(100, rep.widthPercent)) / 100) * visW
      const vBoxH = (Math.max(1, Math.min(100, rep.heightPercent)) / 100) * visH
      const vBoxY =
        visH * (1 - (Math.max(0, Math.min(100, rep.yPercent)) + Math.max(1, rep.heightPercent)) / 100)

      drawReplacementInVisibleBox({
        page,
        vBoxX,
        vBoxY,
        vBoxW,
        vBoxH,
        viewportW: visW,
        viewportH: visH,
        text: rep.text,
        font: rep.bold ? helveticaBold : helvetica,
        explicitFontSize: rep.fontSize,
        align: rep.align,
      })
      editsApplied++
    }
  }
  }

  if (editsApplied === 0) {
    throw new Error(
      'No matching text or target region was edited. Provide valid findText/edits or explicit percentage box replacements.',
    )
  }

  const outBytes = Buffer.from(await pdfDoc.save())
  const baseSlug =
    (input.filename || 'edited-document')
      .toLowerCase()
      .replace(/\.pdf$/i, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'edited-document'

  const storedName = `${baseSlug}-${crypto.randomUUID().slice(0, 6)}.pdf`
  const displayName = `${baseSlug}.pdf`
  await fs.writeFile(path.join(dir, storedName), outBytes)

  return {
    storedName,
    displayName,
    pageCount: pages.length,
    editsApplied,
    dataUrl: `data:application/pdf;base64,${outBytes.toString('base64')}`,
  }
}

export async function listSavedPdfTemplates(): Promise<string[]> {
  try {
    const dir = await ensureDir()
    const tplDir = path.join(dir, 'templates')
    const entries = await fs.readdir(tplDir)
    return entries.filter((f) => f.endsWith('.js')).map((f) => f.replace(/\.js$/, ''))
  } catch {
    return []
  }
}

export async function readSavedPdfTemplate(name: string): Promise<string | null> {
  try {
    const dir = await ensureDir()
    const safe = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '')
    if (!safe) return null
    return await fs.readFile(path.join(dir, 'templates', `${safe}.js`), 'utf8')
  } catch {
    return null
  }
}

export async function runCustomPdfScript(input: {
  filename?: string
  script: string
  saveTemplateName?: string
  uploadedPdfBase64?: string
}): Promise<{
  storedName: string
  displayName: string
  pageCount: number
  savedTemplate?: string
  dataUrl: string
}> {
  const dir = await ensureDir()
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  const uploadedPdfBytes = input.uploadedPdfBase64
    ? new Uint8Array(Buffer.from(input.uploadedPdfBase64, 'base64'))
    : null

  const sandbox = {
    doc,
    jsPDF,
    PDFDocument,
    StandardFonts,
    rgb,
    degrees,
    uploadedPdfBytes,
    renderLatexToPng,
    renderMermaidToPng,
    loadSavedTemplate: readSavedPdfTemplate,
    Math,
    JSON,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Uint8Array,
    Buffer,
    resultBytes: null as Uint8Array | Buffer | null,
  }

  const wrapped = `(async () => {\n${input.script}\n})()`
  const context = vm.createContext(sandbox)
  const scriptObj = new vm.Script(wrapped)
  const returned = await Promise.race([
    Promise.resolve(scriptObj.runInContext(context, { timeout: 6000 })),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Custom PDF script timed out.')), 8000),
    ),
  ])

  let pdfBuffer: Buffer
  const candidate = returned ?? sandbox.resultBytes
  if (candidate instanceof Uint8Array || Buffer.isBuffer(candidate)) {
    pdfBuffer = Buffer.from(candidate)
  } else {
    pdfBuffer = Buffer.from(doc.output('arraybuffer'))
  }

  if (pdfBuffer.byteLength < 100) {
    throw new Error('Custom PDF script produced an empty PDF.')
  }

  const loaded = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true })
  const pageCount = loaded.getPageCount()

  let savedTemplate: string | undefined
  if (input.saveTemplateName && input.saveTemplateName.trim()) {
    const tplSlug = input.saveTemplateName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48)
    if (tplSlug) {
      const tplDir = path.join(dir, 'templates')
      await fs.mkdir(tplDir, { recursive: true })
      await fs.writeFile(path.join(tplDir, `${tplSlug}.js`), input.script, 'utf8')
      savedTemplate = `${tplSlug}.js`
    }
  }

  const baseSlug =
    (input.filename || 'custom-document')
      .toLowerCase()
      .replace(/\.pdf$/i, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'custom-document'

  const storedName = `${baseSlug}-${crypto.randomUUID().slice(0, 6)}.pdf`
  const displayName = `${baseSlug}.pdf`
  await fs.writeFile(path.join(dir, storedName), pdfBuffer)

  return {
    storedName,
    displayName,
    pageCount,
    savedTemplate,
    dataUrl: `data:application/pdf;base64,${pdfBuffer.toString('base64')}`,
  }
}
