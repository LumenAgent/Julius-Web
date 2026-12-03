import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { jsPDF } from 'jspdf'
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
