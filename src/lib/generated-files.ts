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

export async function editPdfFile(input: {
  pdfBase64: string
  filename?: string
  findText?: string
  replaceText?: string
  edits?: Array<{ findText: string; replaceText: string }>
  textSpans?: PdfTextSpanInput[]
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

  // 1. Exact single-span and contiguous multi-word span matching
  if (findReplacePairs.length > 0 && input.textSpans && input.textSpans.length > 0) {
    const spansByPage = new Map<number, PdfTextSpanInput[]>()
    for (const sp of input.textSpans) {
      const list = spansByPage.get(sp.page) ?? []
      list.push(sp)
      spansByPage.set(sp.page, list)
    }

    for (const [pageNum, pageSpans] of spansByPage.entries()) {
      const page = pages[pageNum - 1]
      if (!page) continue
      const mb = page.getMediaBox()

      // Sort top-to-bottom, left-to-right
      const sorted = [...pageSpans].sort((a, b) => {
        if (Math.abs(a.y - b.y) > Math.max(a.height, b.height) * 0.6) return b.y - a.y
        return a.x - b.x
      })

      for (const pair of findReplacePairs) {
        const needleNorm = pair.findText.trim().toLowerCase().replace(/\s+/g, ' ')
        const usedIndices = new Set<number>()

        for (let i = 0; i < sorted.length; i++) {
          if (usedIndices.has(i)) continue
          const startSpan = sorted[i]
          const sx = startSpan.pageWidth > 0 ? mb.width / startSpan.pageWidth : 1
          const sy = startSpan.pageHeight > 0 ? mb.height / startSpan.pageHeight : 1

          // Check single-span match first
          if (startSpan.str.toLowerCase().includes(needleNorm)) {
            const boxX = mb.x + startSpan.x * sx
            const boxY = mb.y + startSpan.y * sy
            const boxW = startSpan.width * sx
            const boxH = startSpan.height * sy
            page.drawRectangle({
              x: Math.max(mb.x, boxX - 2),
              y: Math.max(mb.y, boxY - 2),
              width: boxW + 4,
              height: boxH + 4,
              color: rgb(1, 1, 1),
            })
            const replacedStr = startSpan.str.replace(
              new RegExp(pair.findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
              pair.replaceText,
            )
            let fontSize = Math.max(7, Math.min(24, boxH * 0.9))
            let textW = helvetica.widthOfTextAtSize(replacedStr, fontSize)
            while (textW > boxW + 10 && fontSize > 6) {
              fontSize -= 0.5
              textW = helvetica.widthOfTextAtSize(replacedStr, fontSize)
            }
            const drawX = boxW > textW ? boxX + (boxW - textW) / 2 : boxX
            page.drawText(replacedStr, {
              x: drawX,
              y: boxY + boxH * 0.15,
              size: fontSize,
              font: helvetica,
              color: rgb(0.08, 0.08, 0.1),
            })
            usedIndices.add(i)
            editsApplied++
            continue
          }

          // Check contiguous multi-word span match on same horizontal line (e.g. "DAVID" + "JULIUS")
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

            if (combined.toLowerCase().includes(needleNorm)) {
              const boxX = mb.x + minX * sx
              const boxY = mb.y + minY * sy
              const boxW = (maxX - minX) * sx
              const boxH = (maxY - minY) * sy
              page.drawRectangle({
                x: Math.max(mb.x, boxX - 3),
                y: Math.max(mb.y, boxY - 2),
                width: boxW + 6,
                height: boxH + 4,
                color: rgb(1, 1, 1),
              })
              let fontSize = Math.max(7, Math.min(24, boxH * 0.9))
              let textW = helvetica.widthOfTextAtSize(pair.replaceText, fontSize)
              while (textW > boxW + 12 && fontSize > 6) {
                fontSize -= 0.5
                textW = helvetica.widthOfTextAtSize(pair.replaceText, fontSize)
              }
              const drawX = boxW > textW ? boxX + (boxW - textW) / 2 : boxX
              page.drawText(pair.replaceText, {
                x: drawX,
                y: boxY + boxH * 0.15,
                size: fontSize,
                font: helvetica,
                color: rgb(0.08, 0.08, 0.1),
              })
              for (const idx of matchedIndices) usedIndices.add(idx)
              editsApplied++
              break
            }
            if (combined.length > needleNorm.length + 20) break
          }
        }
      }
    }
  }

  // 2. Coordinate box replacements (works for explicit regions)
  for (const rep of input.replacements ?? []) {
    const targetPages =
      typeof rep.page === 'number' && rep.page >= 1 && rep.page <= pages.length
        ? [pages[rep.page - 1]]
        : pages

    for (const page of targetPages) {
      const mb = page.getMediaBox()
      const x = mb.x + (Math.max(0, Math.min(100, rep.xPercent)) / 100) * mb.width
      const w = (Math.max(1, Math.min(100, rep.widthPercent)) / 100) * mb.width
      const h = (Math.max(1, Math.min(100, rep.heightPercent)) / 100) * mb.height
      const y =
        mb.y +
        mb.height *
          (1 - (Math.max(0, Math.min(100, rep.yPercent)) + Math.max(1, rep.heightPercent)) / 100)

      page.drawRectangle({
        x,
        y: Math.max(mb.y, y),
        width: w,
        height: h,
        color: rgb(1, 1, 1),
      })

      const font = rep.bold ? helveticaBold : helvetica
      let fontSize = rep.fontSize ?? Math.max(8, Math.min(18, h * 0.55))
      let textW = font.widthOfTextAtSize(rep.text, fontSize)
      while (textW > w - 6 && fontSize > 6) {
        fontSize -= 0.5
        textW = font.widthOfTextAtSize(rep.text, fontSize)
      }
      const drawX = rep.align === 'left' ? x + 4 : x + Math.max(2, (w - textW) / 2)
      const drawY = Math.max(mb.y + 2, y + (h - fontSize) / 2 + fontSize * 0.12)

      page.drawText(rep.text, {
        x: drawX,
        y: drawY,
        size: fontSize,
        font,
        color: rgb(0.08, 0.08, 0.1),
      })
      editsApplied++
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
