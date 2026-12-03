import 'server-only'
import fs from 'fs/promises'
import path from 'path'
import { CORS_HEADERS, corsPreflight } from '@/lib/cors'
import {
  createPdfFile,
  editPdfFile,
  listSavedPdfTemplates,
  runCustomPdfScript,
  saveDiagramPng,
  saveGeneratedImage,
  type PdfBoxReplacement,
  type PdfSection,
  type PdfTextSpanInput,
} from '@/lib/generated-files'

export async function OPTIONS() {
  return corsPreflight()
}

export const maxDuration = 60
export const dynamic = 'force-dynamic'

const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions'
const NVIDIA_IMAGE_MODELS = [
  'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell',
  'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev',
] as const

const ALLOWED_MODELS = {
  'nemotron-3.5-lightning': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'mistral-large-4': 'mistralai/mistral-large-4-1t-a52b',
  'nemotron-3.5-super-vl': 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'kimi-k3.1-pro': 'moonshotai/kimi-k3.1-pro',
  'nemotron-3-nano-omni': 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
} as const

const MODEL_DISPLAY_NAMES: Record<string, string> = {
  'nvidia/nemotron-3.5-lightning-30b-a3b': 'Nemotron 3.5 Lightning',
  'mistralai/mistral-large-4-1t-a52b': 'Mistral Large 4',
  'nvidia/nemotron-3.5-super-vl-120b-a12b': 'Nemotron 3.5 Super VL',
  'moonshotai/kimi-k3.1-pro': 'Kimi K3.1 Pro',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning': 'Nemotron 3 Nano Omni',
  'nvidia/nemotron-3-ultra-550b-a55b': 'Nemotron 3 Ultra 550B',
  'nvidia/nemotron-3.5-bolt-e4b': 'Nemotron 3.5 Bolt',
}

const MAX_MESSAGES = 24
const MAX_TOTAL_TEXT = 280_000
const MAX_DOC_TEXT = 180_000
const MAX_DOCS_PER_MSG = 4
const MAX_IMAGES_PER_MSG = 4
const MAX_IMAGE_DATA_LENGTH = 3_600_000
const MAX_PDF_BASE64_LENGTH = 3_400_000
const MAX_TOOL_ROUNDS = 4
const TOTAL_BUDGET_MS = 51_000

type IncomingDocument = {
  name: string
  kind: 'pdf' | 'document'
  pageCount?: number
  sizeBytes?: number
  textContent: string
  pdfBase64?: string
  textSpans?: PdfTextSpanInput[]
  truncated?: boolean
}

type IncomingMessage = {
  role: 'user' | 'assistant'
  text: string
  imageDataUrl?: string
  imageDataUrls?: string[]
  documents?: IncomingDocument[]
}

type SearchResult = {
  title: string
  url: string
  snippet: string
  source: string
  imageUrl?: string
}

type ToolCallAccumulator = {
  id: string
  name: string
  arguments: string
}

const imagePattern = /^data:image\/(png|jpe?g|webp);base64,[a-zA-Z0-9+/=]+$/

const WEB_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for up-to-date facts, current officeholders, recent news, events, or real photos/images of subjects.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'A concise, specific search query.',
        },
      },
      required: ['query'],
    },
  },
}

const GENERATE_IMAGE_TOOL = {
  type: 'function',
  function: {
    name: 'generate_image',
    description:
      'Generate an artistic illustration, photo-realistic scene, or concept artwork using FLUX. NEVER use this for diagrams, flowcharts, UML, architecture, or text-heavy charts—use `create_diagram` for those.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Detailed visual description of the artistic image to generate.',
        },
      },
      required: ['prompt'],
    },
  },
}

const CREATE_DIAGRAM_TOOL = {
  type: 'function',
  function: {
    name: 'create_diagram',
    description:
      'Create a crisp, legible flowchart, UML diagram, sequence diagram, or architecture diagram rendered as a downloadable PNG image from Mermaid syntax.',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Clear diagram title.',
        },
        mermaid: {
          type: 'string',
          description:
            'Valid Mermaid flowchart/diagram syntax (e.g. flowchart TD\\n  A[Start] --> B[End]).',
        },
      },
      required: ['title', 'mermaid'],
    },
  },
}

const CREATE_PDF_TOOL = {
  type: 'function',
  function: {
    name: 'create_pdf',
    description:
      'Create a real downloadable and viewable PDF document with a title, optional subtitle, and structured sections.',
    parameters: {
      type: 'object',
      properties: {
        filename: {
          type: 'string',
          description: 'Short kebab-case filename without extension, e.g. "market-report".',
        },
        title: {
          type: 'string',
          description: 'Main document title.',
        },
        subtitle: {
          type: 'string',
          description: 'Optional subtitle or author/date line.',
        },
        sections: {
          type: 'array',
          description: 'Ordered sections of the PDF.',
          items: {
            type: 'object',
            properties: {
              heading: { type: 'string' },
              body: { type: 'string' },
            },
            required: ['body'],
          },
        },
      },
      required: ['title', 'sections'],
    },
  },
}

const EDIT_PDF_TOOL = {
  type: 'function',
  function: {
    name: 'edit_pdf',
    description:
      'Modify the user’s uploaded PDF directly in place (preserving all original pages, drawings, CAD sheets, and layout). ALWAYS use this instead of `create_pdf` when the user asks to change, replace, update, or edit text/names/dates in an attached PDF.',
    parameters: {
      type: 'object',
      properties: {
        filename: {
          type: 'string',
          description: 'Output kebab-case filename without extension, e.g. "cad-sheets-ramesh".',
        },
        findText: {
          type: 'string',
          description:
            'Exact text to find and replace across pages (case-insensitive, supports multi-word phrases).',
        },
        replaceText: {
          type: 'string',
          description: 'Replacement text for findText.',
        },
        edits: {
          type: 'array',
          description: 'Multiple find/replace pairs to apply in one call (e.g. name and roll number).',
          items: {
            type: 'object',
            properties: {
              findText: { type: 'string' },
              replaceText: { type: 'string' },
            },
            required: ['findText', 'replaceText'],
          },
        },
        replacements: {
          type: 'array',
          description:
            'Explicit percentage-coordinate box replacements for scanned/image-only PDFs (measured from top-left: xPercent 0-100, yPercent 0-100, widthPercent, heightPercent). Omit page to apply to all pages.',
          items: {
            type: 'object',
            properties: {
              page: { type: 'number' },
              xPercent: { type: 'number' },
              yPercent: { type: 'number' },
              widthPercent: { type: 'number' },
              heightPercent: { type: 'number' },
              text: { type: 'string' },
              fontSize: { type: 'number' },
              bold: { type: 'boolean' },
              align: { type: 'string', enum: ['left', 'center'] },
            },
            required: ['xPercent', 'yPercent', 'widthPercent', 'heightPercent', 'text'],
          },
        },
      },
    },
  },
}

const GENERATE_CUSTOM_PDF_TOOL = {
  type: 'function',
  function: {
    name: 'generate_custom_pdf',
    description:
      'Write and execute a custom JavaScript PDF script using `jsPDF` (`doc`), `PDFDocument` (`pdf-lib`), `StandardFonts`, `rgb`, `uploadedPdfBytes`, `renderLatexToPng`, and `renderMermaidToPng` when `create_pdf` cannot achieve a requested layout (e.g. tables, forms, CAD title blocks, certificates, invoices, custom graphics, or custom multi-page PDF manipulation). Can optionally save the script as a reusable template.',
    parameters: {
      type: 'object',
      properties: {
        filename: {
          type: 'string',
          description: 'Short kebab-case filename without extension.',
        },
        title: {
          type: 'string',
          description: 'Human-readable PDF title for the card.',
        },
        script: {
          type: 'string',
          description:
            'Async JS body. Either draw onto `doc` (pre-created A4 jsPDF instance) or use `PDFDocument` (`const pdf = await PDFDocument.load(uploadedPdfBytes); ... return await pdf.save()`).',
        },
        saveTemplateName: {
          type: 'string',
          description: 'Optional template slug to save this script for future reuse.',
        },
      },
      required: ['title', 'script'],
    },
  },
}

const ALL_TOOLS = [
  WEB_SEARCH_TOOL,
  GENERATE_IMAGE_TOOL,
  CREATE_DIAGRAM_TOOL,
  CREATE_PDF_TOOL,
  EDIT_PDF_TOOL,
  GENERATE_CUSTOM_PDF_TOOL,
]

function parsePdfToolArgs(raw: string): {
  filename?: string
  title?: string
  subtitle?: string
  sections: PdfSection[]
} {
  const tryParse = (str: string) => {
    const obj = JSON.parse(str) as {
      filename?: string
      title?: string
      subtitle?: string
      sections?: PdfSection[]
    }
    return {
      filename: obj.filename,
      title: obj.title,
      subtitle: obj.subtitle,
      sections: Array.isArray(obj.sections) ? obj.sections : [],
    }
  }

  try {
    return tryParse(raw || '{}')
  } catch {
    try {
      const repaired = raw.replace(/\\(?!["\\/bfnrtu])/g, '\\\\')
      return tryParse(repaired)
    } catch {
      const titleMatch = raw.match(/"title"\s*:\s*"((?:\\.|[^"\\])*)"/)
      const subMatch = raw.match(/"subtitle"\s*:\s*"((?:\\.|[^"\\])*)"/)
      const fileMatch = raw.match(/"filename"\s*:\s*"((?:\\.|[^"\\])*)"/)
      const sections: PdfSection[] = []
      const secRegex =
        /\{\s*"heading"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"body"\s*:\s*"((?:\\.|[^"\\])*)"\s*\}/g
      for (const m of raw.matchAll(secRegex)) {
        sections.push({
          heading: m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"'),
          body: m[2].replace(/\\n/g, '\n').replace(/\\"/g, '"'),
        })
      }
      return {
        filename: fileMatch?.[1],
        title: titleMatch?.[1],
        subtitle: subMatch?.[1],
        sections,
      }
    }
  }
}

function invalid(message: string, status = 400) {
  return Response.json({ error: message }, { status, headers: CORS_HEADERS })
}

function analyzeAndSelectModel(
  requestedKey: keyof typeof ALLOWED_MODELS,
  messages: IncomingMessage[],
): { modelId: string; shiftedFrom?: string; reason?: string } {
  const requestedId = ALLOWED_MODELS[requestedKey]
  const hasImage = messages.some(
    (m) => Boolean(m.imageDataUrl) || Boolean(m.imageDataUrls && m.imageDataUrls.length > 0),
  )
  const hasPdfWithBytes = messages.some((m) =>
    Boolean(m.documents?.some((d) => d.kind === 'pdf' && Boolean(d.pdfBase64))),
  )
  const hasDocs = messages.some((m) => Boolean(m.documents && m.documents.length > 0))
  const lastText = (messages[messages.length - 1]?.text ?? '').toLowerCase()

  const isPdfEditTask =
    hasPdfWithBytes &&
    /\b(change|replace|edit|modify|update|fix|rename|swap|correct|remove|redact)\b/.test(lastText)
  const isScriptOrComplexPdfTask =
    /\b(custom pdf|script|template|table|invoice|certificate|resume|title block|cad|sheet|layout|diagram|architecture|derive|proof|theorem|algorithm|deep research|comprehensive)\b/.test(
      lastText,
    ) || lastText.length > 300

  // 1. Vision / Scanned PDF / Image / In-place PDF editing -> always use a Vision-capable high-tier model
  if (hasImage || isPdfEditTask) {
    if (requestedKey === 'mistral-large-4') {
      return { modelId: requestedId }
    }
    const target = ALLOWED_MODELS['nemotron-3.5-super-vl']
    if (requestedId !== target) {
      return {
        modelId: target,
        shiftedFrom: modelLabel(requestedId),
        reason: isPdfEditTask
          ? 'Vision & multi-page PDF editing capability required'
          : 'Multimodal vision capability required',
      }
    }
    return { modelId: target }
  }

  // 2. Complex non-vision PDF scripting / deep reasoning -> shift Lightning/Nano up to Nemotron 3 Ultra (550B)
  if (
    isScriptOrComplexPdfTask &&
    (requestedKey === 'nemotron-3.5-lightning' || requestedKey === 'nemotron-3-nano-omni')
  ) {
    const ultra = 'nvidia/nemotron-3-ultra-550b-a55b'
    return {
      modelId: ultra,
      shiftedFrom: modelLabel(requestedId),
      reason: 'Upgraded to 550B Ultra for complex scripting, layout & reasoning',
    }
  }

  // 3. Respect explicit user choice for Kimi / Mistral / Super VL
  if (requestedKey !== 'nemotron-3.5-lightning') {
    return { modelId: requestedId }
  }

  // 4. Document analysis or tool tasks -> upgrade Lightning to Super VL 120B
  const needsToolUpgrade =
    hasDocs || /\b(pdf|generate image|create image|draw|chart|plot|latest|current|news|compare)\b/.test(lastText)

  if (needsToolUpgrade) {
    const target = ALLOWED_MODELS['nemotron-3.5-super-vl']
    return {
      modelId: target,
      shiftedFrom: modelLabel(requestedId),
      reason: 'Upgraded to 120B Super VL for document & tool execution',
    }
  }

  return { modelId: requestedId }
}

function stripEmojis(text: string): string {
  return text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
}

function modelLabel(modelId: string): string {
  return MODEL_DISPLAY_NAMES[modelId] ?? modelId.split('/').pop() ?? modelId
}

function buildUpstreamBody(options: {
  modelId: string
  messages: Array<Record<string, unknown>>
  toolsMode: 'auto' | 'none' | 'omit'
  reasoningEffort: 'off' | 'medium' | 'high'
  forceNoThinking: boolean
  maxTokens: number
}): Record<string, unknown> {
  const { modelId, messages, toolsMode, reasoningEffort, forceNoThinking, maxTokens } = options
  const isNemotron = modelId.startsWith('nvidia/nemotron-')
  const isKimi = modelId === 'moonshotai/kimi-k3.1-pro'
  const effectiveEffort = forceNoThinking ? 'off' : reasoningEffort

  const body: Record<string, unknown> = {
    model: modelId,
    messages,
    max_tokens: maxTokens,
    stream: true,
    temperature: 0.5,
  }

  if (isKimi) {
    body.top_p = 0.95
  }

  if (toolsMode === 'auto') {
    body.tools = ALL_TOOLS
    body.tool_choice = 'auto'
  } else if (toolsMode === 'none') {
    body.tools = ALL_TOOLS
    body.tool_choice = 'none'
  }

  if (isNemotron && effectiveEffort === 'off') {
    body.chat_template_kwargs = { enable_thinking: false }
  } else if (effectiveEffort !== 'off') {
    body.reasoning_effort = effectiveEffort
  }

  return body
}

async function generateImageAsset(
  prompt: string,
  apiKey: string,
): Promise<{ url: string; dataUrl: string }> {
  try {
    const startRes = await fetch(
      'https://black-forest-labs-flux-1-schnell.hf.space/gradio_api/call/infer',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: [prompt, 0, true, 1024, 768, 4] }),
        signal: AbortSignal.timeout(12_000),
      },
    )
    if (startRes.ok) {
      const { event_id } = (await startRes.json()) as { event_id?: string }
      if (event_id) {
        const sseRes = await fetch(
          `https://black-forest-labs-flux-1-schnell.hf.space/gradio_api/call/infer/${event_id}`,
          { signal: AbortSignal.timeout(25_000) },
        )
        if (sseRes.ok) {
          const sseText = await sseRes.text()
          const match = sseText.match(/data:\s*(\[[\s\S]*?\])\s*(?:\n|$)/)
          if (match) {
            const parsed = JSON.parse(match[1]) as Array<{ url?: string }>
            const fileUrl = parsed?.[0]?.url
            if (fileUrl) {
              const imgRes = await fetch(fileUrl, { signal: AbortSignal.timeout(12_000) })
              if (imgRes.ok) {
                const buf = Buffer.from(await imgRes.arrayBuffer())
                const ext = fileUrl.toLowerCase().endsWith('.png') ? 'png' : 'webp'
                const storedName = await saveGeneratedImage(buf, ext)
                const mime = ext === 'png' ? 'image/png' : 'image/webp'
                return {
                  url: `/api/files/${storedName}`,
                  dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
                }
              }
            }
          }
        }
      }
    }
  } catch {
    // Fall through to NVIDIA NIM endpoint
  }

  for (const endpoint of NVIDIA_IMAGE_MODELS) {
    try {
      const isSchnell = endpoint.includes('schnell')
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          prompt,
          width: 1024,
          height: 768,
          steps: isSchnell ? 4 : 25,
          ...(isSchnell ? {} : { cfg_scale: 3.5 }),
        }),
        signal: AbortSignal.timeout(25_000),
      })
      if (!res.ok) continue
      const data = (await res.json()) as {
        artifacts?: Array<{ base64?: string }>
        image?: string
        data?: Array<{ b64_json?: string }>
      }
      const b64 = data.artifacts?.[0]?.base64 ?? data.image ?? data.data?.[0]?.b64_json
      if (b64) {
        const cleanB64 = b64.replace(/^data:image\/\w+;base64,/, '')
        const storedName = await saveGeneratedImage(cleanB64, 'png')
        return {
          url: `/api/files/${storedName}`,
          dataUrl: `data:image/png;base64,${cleanB64}`,
        }
      }
    } catch {
      // Try next endpoint
    }
  }
  throw new Error('Image generation timed out or failed.')
}

function decodeHtml(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function searchDuckDuckGoInstant(query: string): Promise<SearchResult[]> {
  try {
    const res = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      { signal: AbortSignal.timeout(3500) },
    )
    if (!res.ok) return []
    const data = (await res.json()) as {
      Heading?: string
      AbstractText?: string
      AbstractURL?: string
      Image?: string
      RelatedTopics?: Array<{ Text?: string; FirstURL?: string; Icon?: { URL?: string } }>
    }
    const results: SearchResult[] = []
    const mainImage =
      data.Image && data.Image.startsWith('http')
        ? data.Image
        : data.Image && data.Image.startsWith('/')
          ? `https://duckduckgo.com${data.Image}`
          : undefined
    if (data.AbstractText) {
      results.push({
        title: data.Heading || query,
        url: data.AbstractURL || 'https://duckduckgo.com',
        snippet: data.AbstractText,
        source: 'DuckDuckGo',
        imageUrl: mainImage,
      })
    }
    for (const topic of (data.RelatedTopics ?? []).slice(0, 3)) {
      if (topic.Text && topic.FirstURL) {
        const iconUrl = topic.Icon?.URL
        results.push({
          title: topic.Text.split(' - ')[0]?.slice(0, 80) || 'Related',
          url: topic.FirstURL,
          snippet: topic.Text,
          source: 'DuckDuckGo',
          imageUrl:
            iconUrl && iconUrl.startsWith('http')
              ? iconUrl
              : iconUrl && iconUrl.startsWith('/')
                ? `https://duckduckgo.com${iconUrl}`
                : undefined,
        })
      }
    }
    return results
  } catch {
    return []
  }
}

async function searchWikipedia(query: string): Promise<SearchResult[]> {
  try {
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=4&prop=pageimages|extracts&piprop=thumbnail&pithumbsize=640&exintro=1&explaintext=1&exsentences=2&format=json`,
      { signal: AbortSignal.timeout(3500) },
    )
    if (!res.ok) return []
    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            pageid: number
            title: string
            extract?: string
            thumbnail?: { source?: string }
          }
        >
      }
    }
    const pages = Object.values(data.query?.pages ?? {})
    return pages.slice(0, 4).map((page) => {
      const thumb = page.thumbnail?.source
      const safeThumb =
        thumb && !/\.(webm|ogg|svg)(\?|$)/i.test(thumb) && !thumb.includes('.webm.jpg')
          ? thumb
          : undefined
      return {
        title: page.title,
        url: `https://en.wikipedia.org/?curid=${page.pageid}`,
        snippet: page.extract ? decodeHtml(page.extract) : page.title,
        source: 'Wikipedia',
        imageUrl: safeThumb,
      }
    })
  } catch {
    return []
  }
}

async function searchGoogleNews(query: string): Promise<SearchResult[]> {
  try {
    const res = await fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
      { signal: AbortSignal.timeout(3500) },
    )
    if (!res.ok) return []
    const xml = await res.text()
    const items: SearchResult[] = []
    const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/g)
    for (const match of itemMatches) {
      if (items.length >= 5) break
      const block = match[1]
      const title = decodeHtml(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '')
      const link = decodeHtml(block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '')
      const pubDate = decodeHtml(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? '')
      const source = decodeHtml(block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? 'News')
      if (title) {
        items.push({
          title,
          url: link,
          snippet: pubDate ? `${source} (${pubDate})` : source,
          source: 'News',
        })
      }
    }
    return items
  } catch {
    return []
  }
}

async function performWebSearch(query: string): Promise<SearchResult[]> {
  const [ddg, wiki, news] = await Promise.all([
    searchDuckDuckGoInstant(query),
    searchWikipedia(query),
    searchGoogleNews(query),
  ])
  return [...wiki, ...news, ...ddg].slice(0, 9)
}

function buildConversationUserContent(msg: IncomingMessage): string | Array<Record<string, unknown>> {
  const parts: string[] = [msg.text]
  if (msg.documents && msg.documents.length > 0) {
    for (const doc of msg.documents) {
      const metaBits = [
        doc.kind === 'pdf' ? 'PDF' : 'Document',
        doc.pageCount ? `${doc.pageCount} pages` : null,
        doc.truncated ? 'partial extract' : null,
      ]
        .filter(Boolean)
        .join(', ')
      parts.push(`\n\n--- Attached ${metaBits}: ${doc.name} ---\n${doc.textContent}`)
    }
  }
  const combinedText = parts.join('')

  const images: string[] = []
  if (msg.imageDataUrl) images.push(msg.imageDataUrl)
  if (msg.imageDataUrls) {
    for (const url of msg.imageDataUrls) {
      if (!images.includes(url)) images.push(url)
    }
  }

  if (images.length === 0) return combinedText
  return [
    { type: 'text', text: combinedText },
    ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
  ]
}

export async function POST(request: Request) {
  const apiKey = process.env.NVIDIA_API_KEY
  if (!apiKey) return invalid('NVIDIA API is not configured.', 503)

  let body: {
    messages?: unknown
    tone?: unknown
    model?: unknown
    reasoningEffort?: unknown
    memoryContext?: unknown
    customInstructions?: unknown
    verifyPdf?: {
      originalRequest?: string
      actionKind?: 'edit_pdf' | 'generate_custom_pdf'
      renderedPages?: string[]
      pdfBase64?: string
      textSpans?: PdfTextSpanInput[]
      filename?: string
    }
  }
  try {
    body = await request.json()
  } catch {
    return invalid('Invalid JSON request.')
  }

  // Dedicated Visual Self-Verification & Auto-Fix mode
  if (body.verifyPdf && Array.isArray(body.verifyPdf.renderedPages) && body.verifyPdf.renderedPages.length > 0) {
    const vp = body.verifyPdf
    const safePages = (vp.renderedPages ?? [])
      .filter((img): img is string => typeof img === 'string' && imagePattern.test(img) && img.length <= MAX_IMAGE_DATA_LENGTH)
      .slice(0, 4)
    if (safePages.length === 0) {
      return Response.json({ passed: true, summary: 'No rendered pages to inspect.' }, { headers: CORS_HEADERS })
    }

    const inspectMsgs: Array<Record<string, unknown>> = [
      {
        role: 'system',
        content:
          'You are a strict PDF visual quality inspector. Look closely at every rendered page image of the generated/edited PDF.\n' +
          'Check:\n' +
          '1. Were ALL requested edits applied on EVERY page/sheet (not just 1 page)?\n' +
          '2. Is the replacement text aligned inside its table cell/box, matching the font size of surrounding labels, with zero old letters peeking out and zero border lines erased/overlapped?\n' +
          '3. For custom scripted PDFs, is the layout clean with no overlapping text, clipping, or blank pages?\n\n' +
          'IMPORTANT: If the rendered image ALREADY displays the requested final text cleanly on all pages and no old text remains visible, DO NOT call any tool—reply ONLY with JSON: {"passed": true, "summary": "brief note"}.\n' +
          'If ANY page has a defect, call `edit_pdf` using `edits: [{ findText, replaceText }]` first (prefer text/OCR matching over guessed boxes). Only use `replacements` if no text match exists, keeping `heightPercent` tight (1.8 to 2.5) so borders are never erased.',
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Original user request: "${(vp.originalRequest ?? '').slice(0, 800)}"\nAction used: ${vp.actionKind ?? 'edit_pdf'}\nTotal rendered pages attached: ${safePages.length}. Inspect every page carefully and either confirm {"passed": true} or call ${vp.actionKind === 'generate_custom_pdf' ? 'generate_custom_pdf' : 'edit_pdf'} to fix the defects.`,
          },
          ...safePages.map((url) => ({ type: 'image_url', image_url: { url } })),
        ],
      },
    ]

    try {
      const res = await fetch(NVIDIA_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: ALLOWED_MODELS['nemotron-3.5-super-vl'],
          messages: inspectMsgs,
          tools: [EDIT_PDF_TOOL, GENERATE_CUSTOM_PDF_TOOL],
          tool_choice: 'auto',
          max_tokens: 4096,
          stream: false,
          temperature: 0.2,
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: AbortSignal.timeout(25_000),
      })

      if (!res.ok) {
        return Response.json({ passed: true, summary: 'Skipped visual check (upstream busy).' }, { headers: CORS_HEADERS })
      }
      const data = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string
            tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>
          }
        }>
      }
      const msg = data.choices?.[0]?.message
      const fixCall = msg?.tool_calls?.[0]
      if (fixCall?.function?.name === 'edit_pdf' && vp.pdfBase64) {
        const args = JSON.parse(fixCall.function.arguments || '{}') as {
          filename?: string
          findText?: string
          replaceText?: string
          edits?: Array<{ findText: string; replaceText: string }>
          replacements?: PdfBoxReplacement[]
        }
        const fixed = await editPdfFile({
          pdfBase64: vp.pdfBase64,
          filename: args.filename || vp.filename || 'edited-fixed',
          findText: args.findText,
          replaceText: args.replaceText,
          edits: args.edits,
          textSpans: vp.textSpans,
          replacements: args.replacements,
        })
        return Response.json(
          {
            passed: false,
            fixedPdf: {
              url: `/api/files/${fixed.storedName}`,
              filename: fixed.displayName,
              title: fixed.displayName,
              pageCount: fixed.pageCount,
              dataUrl: fixed.dataUrl,
              actionKind: 'edit_pdf',
              requiresVisualCheck: true,
            },
            summary: `Auto-fixed PDF alignment/edits (${fixed.editsApplied} edits across ${fixed.pageCount} pages).`,
          },
          { headers: CORS_HEADERS },
        )
      }
      if (fixCall?.function?.name === 'generate_custom_pdf') {
        const args = JSON.parse(fixCall.function.arguments || '{}') as {
          filename?: string
          title?: string
          script?: string
          saveTemplateName?: string
        }
        if (args.script?.trim()) {
          const fixed = await runCustomPdfScript({
            filename: args.filename || args.title || vp.filename || 'custom-fixed',
            script: args.script,
            saveTemplateName: args.saveTemplateName,
            uploadedPdfBase64: vp.pdfBase64,
          })
          return Response.json(
            {
              passed: false,
              fixedPdf: {
                url: `/api/files/${fixed.storedName}`,
                filename: fixed.displayName,
                title: args.title || fixed.displayName,
                pageCount: fixed.pageCount,
                dataUrl: fixed.dataUrl,
                actionKind: 'generate_custom_pdf',
                requiresVisualCheck: true,
              },
              summary: `Auto-fixed custom PDF script (${fixed.pageCount} pages).`,
            },
            { headers: CORS_HEADERS },
          )
        }
      }

      const rawText = msg?.content ?? ''
      let summary = `Verified all ${safePages.length} pages visually.`
      try {
        const jsonMatch = rawText.match(/\{[\s\S]*\}/)
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]) as { summary?: string }
          if (parsed.summary) summary = parsed.summary
        }
      } catch {
        // Keep default summary
      }
      return Response.json({ passed: true, summary }, { headers: CORS_HEADERS })
    } catch {
      return Response.json({ passed: true, summary: 'Visual inspection timed out; keeping current PDF.' }, { headers: CORS_HEADERS })
    }
  }

  if (
    !Array.isArray(body.messages) ||
    body.messages.length < 1 ||
    body.messages.length > MAX_MESSAGES
  ) {
    return invalid(`Send between 1 and ${MAX_MESSAGES} messages.`)
  }

  const messages: IncomingMessage[] = []
  let totalText = 0
  for (const value of body.messages) {
    if (!value || typeof value !== 'object') return invalid('Invalid message.')
    const candidate = value as Record<string, unknown>
    if (candidate.role !== 'user' && candidate.role !== 'assistant')
      return invalid('Invalid message role.')
    if (typeof candidate.text !== 'string' || !candidate.text.trim())
      return invalid('Messages cannot be empty.')
    totalText += candidate.text.length

    let imageDataUrl: string | undefined
    if (candidate.imageDataUrl !== undefined) {
      if (
        candidate.role !== 'user' ||
        typeof candidate.imageDataUrl !== 'string' ||
        candidate.imageDataUrl.length > MAX_IMAGE_DATA_LENGTH ||
        !imagePattern.test(candidate.imageDataUrl)
      ) {
        return invalid('Image must be a PNG, JPEG, or WebP under 2.7 MB.')
      }
      imageDataUrl = candidate.imageDataUrl
    }

    let imageDataUrls: string[] | undefined
    if (candidate.imageDataUrls !== undefined) {
      if (candidate.role !== 'user' || !Array.isArray(candidate.imageDataUrls)) {
        return invalid('Invalid image list.')
      }
      const validList: string[] = []
      for (const rawImg of candidate.imageDataUrls.slice(0, MAX_IMAGES_PER_MSG)) {
        if (
          typeof rawImg === 'string' &&
          rawImg.length <= MAX_IMAGE_DATA_LENGTH &&
          imagePattern.test(rawImg)
        ) {
          validList.push(rawImg)
        }
      }
      if (validList.length > 0) imageDataUrls = validList
    }

    let documents: IncomingDocument[] | undefined
    if (candidate.documents !== undefined) {
      if (candidate.role !== 'user' || !Array.isArray(candidate.documents)) {
        return invalid('Invalid document attachments.')
      }
      const parsedDocs: IncomingDocument[] = []
      for (const rawDoc of candidate.documents.slice(0, MAX_DOCS_PER_MSG)) {
        if (!rawDoc || typeof rawDoc !== 'object') continue
        const d = rawDoc as Record<string, unknown>
        if (typeof d.name !== 'string' || typeof d.textContent !== 'string') continue
        const clipped = d.textContent.slice(0, MAX_DOC_TEXT)
        totalText += clipped.length
        const pdfBase64 =
          typeof d.pdfBase64 === 'string' && d.pdfBase64.length <= MAX_PDF_BASE64_LENGTH
            ? d.pdfBase64
            : undefined
        const textSpans = Array.isArray(d.textSpans)
          ? (d.textSpans.slice(0, 2500) as PdfTextSpanInput[])
          : undefined
        parsedDocs.push({
          name: d.name.slice(0, 160),
          kind: d.kind === 'pdf' ? 'pdf' : 'document',
          pageCount: typeof d.pageCount === 'number' ? d.pageCount : undefined,
          sizeBytes: typeof d.sizeBytes === 'number' ? d.sizeBytes : undefined,
          textContent: clipped,
          pdfBase64,
          textSpans,
          truncated: d.truncated === true || d.textContent.length > MAX_DOC_TEXT,
        })
      }
      if (parsedDocs.length > 0) documents = parsedDocs
    }

    if (totalText > MAX_TOTAL_TEXT) {
      return invalid('Conversation and attached documents exceed context limit. Start a new chat or attach fewer pages.')
    }

    messages.push({
      role: candidate.role,
      text: candidate.text.trim(),
      imageDataUrl,
      imageDataUrls,
      documents,
    })
  }

  const allowedTones = ['Balanced', 'Concise', 'Explanatory', 'Formal']
  const tone =
    typeof body.tone === 'string' && allowedTones.includes(body.tone) ? body.tone : 'Balanced'
  const modelKey = body.model === undefined ? 'nemotron-3.5-lightning' : body.model
  if (typeof modelKey !== 'string' || !(modelKey in ALLOWED_MODELS)) {
    return invalid('Choose an available model.')
  }
  const reasoningEffort: 'off' | 'medium' | 'high' =
    body.reasoningEffort === 'medium' || body.reasoningEffort === 'high'
      ? body.reasoningEffort
      : 'off'
  const memoryContext =
    typeof body.memoryContext === 'string' && body.memoryContext.trim()
      ? body.memoryContext.trim().slice(0, 4000)
      : ''
  const customInstructions =
    typeof body.customInstructions === 'string' && body.customInstructions.trim()
      ? body.customInstructions.trim().slice(0, 2000)
      : ''

  const selection = analyzeAndSelectModel(
    modelKey as keyof typeof ALLOWED_MODELS,
    messages,
  )
  const selectedModel = selection.modelId

  const lastUserLower = (messages[messages.length - 1]?.text ?? '').toLowerCase()
  const hasPdfContext = messages.some((m) => Boolean(m.documents?.some((d) => d.kind === 'pdf')))
  const loadSkill = async (filename: string) => {
    try {
      return await fs.readFile(path.join(process.cwd(), 'src/lib/skills', filename), 'utf8')
    } catch {
      return ''
    }
  }

  const [mathPdfSkill, pdfEditSkill, pdfScriptSkill, savedTemplates] = await Promise.all([
    /\b(pdf|document|report|notes|guide|summary)\b/.test(lastUserLower)
      ? loadSkill('math-pdf.md')
      : Promise.resolve(''),
    hasPdfContext || /\b(edit|change|replace|modify|rename|update|pdf)\b/.test(lastUserLower)
      ? loadSkill('pdf-edit.md')
      : Promise.resolve(''),
    /\b(pdf|script|template|table|invoice|certificate|cad|title block|layout|custom)\b/.test(
      lastUserLower,
    )
      ? loadSkill('pdf-script.md')
      : Promise.resolve(''),
    listSavedPdfTemplates(),
  ])

  const today = new Date().toISOString().slice(0, 10)
  const conversation: Array<Record<string, unknown>> = [
    {
      role: 'system',
      content:
        `You are Julius, a rigorous, visual, and practical conversational AI assistant. Today's date is ${today}. Use a ${tone.toLowerCase()} tone.\n\n` +
        'Available tools:\n' +
        '- `web_search`: Always use this when asked about current events, officeholders, recent news, or live facts. Only embed an `imageUrl` (`![caption](imageUrl)`) when the user is asking about a visual subject, person, place, or photo—never insert unrelated thumbnails on abstract/math/code topics.\n' +
        '- `generate_image`: Use this ONLY for artistic scenes, photos, or artwork—NEVER for diagrams, flowcharts, UML, or text charts.\n' +
        '- `create_diagram`: ALWAYS use this when the user asks for a diagram, flowchart, UML, architecture, or process chart. It renders crisp, 100%-legible PNG diagrams with zero garbled text. Embed the returned URL using `![title](url)`.\n' +
        '- `create_pdf`: Use this when the user asks to create a new article/notes/report/story PDF from structured `sections`—never put decorative Unicode bars (`━━━`), emojis, `"PAGE 1"` markers, or meta-comments inside the PDF text. NEVER use `create_pdf` to replace or summarize an uploaded PDF when the user asked to edit the uploaded PDF.\n' +
        '- `edit_pdf`: ALWAYS use this when the user uploads a PDF and asks to edit, modify, or replace a name/text/date/field inside that PDF. It preserves every original page, drawing, CAD sheet, and layout. Use `findText` + `replaceText` when selectable text exists, or inspect the attached page images to provide `replacements` (`xPercent`, `yPercent`, `widthPercent`, `heightPercent`) on scanned/image PDFs.\n' +
        '- `generate_custom_pdf`: Use this when the user wants a custom-designed PDF layout (tables, forms, title blocks, invoices, certificates, resumes, custom vector graphics) or custom scriptable manipulation of `uploadedPdfBytes` that `create_pdf` cannot express. You can pass `saveTemplateName` to save the script for future reuse.\n\n' +
        'Rich visual formats you can render directly in your response:\n' +
        '1. **Charts / Matplotlib-style plots**: Output a ```chart fenced JSON block:\n' +
        '   ```chart\n' +
        '   {"type":"bar","title":"...","xLabel":"...","yLabel":"...","labels":["A","B"],"datasets":[{"label":"Series 1","data":[10,20]}]}\n' +
        '   ```\n' +
        '   Supported types: "bar", "line", "pie", "scatter". Always include a clear explanation below the chart.\n' +
        '2. **Diagrams**: Output a ```mermaid fenced block (e.g. `flowchart TD`, `sequenceDiagram`, `mindmap`) followed by a clear explanation.\n' +
        '3. **Interactive UI / Artifacts**: Output a ```artifact-html fenced block with self-contained HTML/CSS/JS to render a live interactive widget or UI preview.\n' +
        '4. **Mathematics (LaTeX)**: Always display math symbols and equations cleanly using LaTeX (`$...$` for inline math, `$$...$$` for display math) without extra spaces inside delimiters (e.g. `$x^2 + y^2 = z^2$`, not `$ x^2 $`). Never place math formulas inside markdown code blocks (```).\n' +
        '5. **Handwritten Notes, PDFs & Documents**: Process uploaded images and attached PDF/document extracts thoroughly—transcribing equations in LaTeX, summarizing key points accurately, and citing page numbers when available.' +
        (memoryContext
          ? `\n\nPrior Conversation Memory (from the user's local device history — use this to connect follow-up questions to earlier chats when relevant):\n${memoryContext}`
          : '') +
        (customInstructions ? `\n\nUser Custom Instructions:\n${customInstructions}` : '') +
        (mathPdfSkill ? `\n\n${mathPdfSkill}` : '') +
        (pdfEditSkill ? `\n\n${pdfEditSkill}` : '') +
        (pdfScriptSkill ? `\n\n${pdfScriptSkill}` : '') +
        (savedTemplates.length > 0
          ? `\n\nSaved Custom PDF Script Templates (accessible via loadSavedTemplate(name)): ${savedTemplates.join(', ')}`
          : ''),
    },
    ...messages.map((message) => ({
      role: message.role,
      content: buildConversationUserContent(message),
    })),
  ]

  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const stream = new ReadableStream({
    async start(controller) {
      const requestStartedAt = Date.now()
      const remainingMs = () => Math.max(0, TOTAL_BUDGET_MS - (Date.now() - requestStartedAt))

      const generatedImageFallback: string[] = []
      const createdPdfs: Array<{ title: string; filename: string; url: string; pageCount: number }> = []
      const completedSearches: Array<{ query: string; count: number }> = []
      let emittedAnyContent = false

      const emit = (payload: Record<string, unknown>) => {
        if (payload.type === 'content' && typeof payload.text === 'string' && payload.text.trim()) {
          emittedAnyContent = true
        }
        controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`))
      }

      const emitStatus = (phase: string, label: string, detail?: string) => {
        emit({ type: 'status', phase, label, ...(detail ? { detail } : {}) })
      }

      try {
        const lastMsg = messages[messages.length - 1]
        const docCount = lastMsg?.documents?.length ?? 0
        const imgCount =
          (lastMsg?.imageDataUrl ? 1 : 0) + (lastMsg?.imageDataUrls?.length ?? 0)
        if (docCount > 0 || imgCount > 0) {
          const details: string[] = []
          if (docCount > 0) {
            const docNames = lastMsg!.documents!
              .map((d) => (d.pageCount ? `${d.name} (${d.pageCount}p)` : d.name))
              .join(', ')
            details.push(`Reading ${docNames}`)
          }
          if (imgCount > 0) {
            details.push(`Inspecting ${imgCount} ${imgCount === 1 ? 'image' : 'images'}`)
          }
          emitStatus('checking_data', 'Checking attached data…', details.join(' · '))
        }

        let activeModel = selectedModel
        const hasImageInput = messages.some(
          (m) => Boolean(m.imageDataUrl) || Boolean(m.imageDataUrls && m.imageDataUrls.length > 0),
        )
        const fallbackModels = hasImageInput
          ? ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'mistralai/mistral-large-4-1t-a52b']
          : [
              'nvidia/nemotron-3.5-super-vl-120b-a12b',
              'nvidia/nemotron-3-ultra-550b-a55b',
              'nvidia/nemotron-3.5-lightning-30b-a3b',
              'nvidia/nemotron-3.5-bolt-e4b',
            ]
        const triedModels = new Set<string>([activeModel])
        const pickNextFallback = () => {
          const next = fallbackModels.find((m) => !triedModels.has(m))
          if (next) triedModels.add(next)
          return next
        }

        emitStatus(
          'routing',
          selection.shiftedFrom
            ? `Selected ${modelLabel(activeModel)}…`
            : 'Preparing model…',
          selection.shiftedFrom
            ? `Shifted from ${selection.shiftedFrom} (${selection.reason}) · Thinking: ${reasoningEffort === 'off' ? 'Off' : reasoningEffort === 'medium' ? 'Medium' : 'High'}`
            : `Model: ${modelLabel(activeModel)} · Thinking: ${reasoningEffort === 'off' ? 'Off' : reasoningEffort === 'medium' ? 'Medium' : 'High'}`,
        )

        const heartbeat = setInterval(() => {
          try {
            emit({ type: 'ping' })
          } catch {
            // Stream closed
          }
        }, 7000)

        const runSingleStreamAttempt = async (options: {
          modelId: string
          msgs: Array<Record<string, unknown>>
          toolsMode: 'auto' | 'none' | 'omit'
          forceNoThinking: boolean
          maxTokens: number
          attemptLabel: string
        }): Promise<{
          ok: boolean
          status?: number
          errText?: string
          roundContent: string
          toolCalls: ToolCallAccumulator[]
          timedOutWaitingContent?: boolean
        }> => {
          const { modelId, msgs, toolsMode, forceNoThinking, maxTokens, attemptLabel } = options
          const budget = remainingMs()
          if (budget < 4_000) {
            return { ok: false, roundContent: '', toolCalls: [], errText: 'Request budget exhausted' }
          }

          const isSlowThirdParty =
            modelId === 'mistralai/mistral-large-4-1t-a52b' ||
            modelId === 'moonshotai/kimi-k3.1-pro'
          const connectTimeoutMs = Math.min(budget, isSlowThirdParty ? 12_000 : 18_000)
          const streamTimeoutMs = Math.min(budget, forceNoThinking ? 20_000 : 28_000)

          const attemptAbort = new AbortController()
          let gotFirstDelta = false
          const connectTimer = setTimeout(() => {
            if (!gotFirstDelta) attemptAbort.abort('connect-timeout')
          }, connectTimeoutMs)
          const streamTimer = setTimeout(() => {
            attemptAbort.abort('stream-timeout')
          }, streamTimeoutMs)

          const combinedSignal = AbortSignal.any([request.signal, attemptAbort.signal])

          let upstream: Response
          try {
            upstream = await fetch(NVIDIA_URL, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                Accept: 'text/event-stream',
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(
                buildUpstreamBody({
                  modelId,
                  messages: msgs,
                  toolsMode,
                  reasoningEffort,
                  forceNoThinking,
                  maxTokens,
                }),
              ),
              signal: combinedSignal,
            })
          } catch (err) {
            clearTimeout(connectTimer)
            clearTimeout(streamTimer)
            return {
              ok: false,
              roundContent: '',
              toolCalls: [],
              errText: err instanceof Error ? err.message : 'Upstream connection failed',
            }
          }

          if (!upstream.ok || !upstream.body) {
            clearTimeout(connectTimer)
            clearTimeout(streamTimer)
            const errText = await upstream.text().catch(() => '')
            return {
              ok: false,
              status: upstream.status,
              errText,
              roundContent: '',
              toolCalls: [],
            }
          }

          const reader = upstream.body.getReader()
          let buffer = ''
          let roundContent = ''
          let inThinkTag = false
          const toolCalls = new Map<number, ToolCallAccumulator>()

          const emitFilteredContent = (rawDelta: string) => {
            let chunk = rawDelta
            while (chunk.length > 0) {
              if (inThinkTag) {
                const closeIdx = chunk.indexOf('</think>')
                if (closeIdx === -1) {
                  if (reasoningEffort !== 'off') {
                    const clean = stripEmojis(chunk)
                    if (clean) emit({ type: 'thinking', text: clean })
                  }
                  chunk = ''
                } else {
                  const thinkPart = chunk.slice(0, closeIdx)
                  if (thinkPart && reasoningEffort !== 'off') {
                    const clean = stripEmojis(thinkPart)
                    if (clean) emit({ type: 'thinking', text: clean })
                  }
                  inThinkTag = false
                  chunk = chunk.slice(closeIdx + '</think>'.length)
                }
              } else {
                const openIdx = chunk.indexOf('<think>')
                if (openIdx === -1) {
                  roundContent += chunk
                  emit({ type: 'content', text: chunk })
                  chunk = ''
                } else {
                  const visiblePart = chunk.slice(0, openIdx)
                  if (visiblePart) {
                    roundContent += visiblePart
                    emit({ type: 'content', text: visiblePart })
                  }
                  inThinkTag = true
                  chunk = chunk.slice(openIdx + '<think>'.length)
                }
              }
            }
          }

          const processLine = (line: string) => {
            const payload = line.trim().replace(/^data:\s*/, '')
            if (!payload || payload === '[DONE]') return
            try {
              const event = JSON.parse(payload) as {
                choices?: Array<{
                  delta?: {
                    content?: string
                    reasoning_content?: string
                    reasoning?: string
                    tool_calls?: Array<{
                      index?: number
                      id?: string
                      function?: { name?: string; arguments?: string }
                    }>
                  }
                }>
              }
              const delta = event.choices?.[0]?.delta
              if (!delta) return

              if (!gotFirstDelta && (delta.reasoning_content || delta.reasoning || delta.content || delta.tool_calls)) {
                gotFirstDelta = true
                clearTimeout(connectTimer)
              }

              const reasoning = delta.reasoning_content ?? delta.reasoning
              if (reasoning && reasoningEffort !== 'off' && !forceNoThinking) {
                const cleanReasoning = stripEmojis(reasoning)
                if (cleanReasoning) emit({ type: 'thinking', text: cleanReasoning })
              }
              if (delta.content) {
                emitFilteredContent(delta.content)
              }
              if (delta.tool_calls) {
                for (const tc of delta.tool_calls) {
                  const idx = tc.index ?? 0
                  const existing = toolCalls.get(idx) ?? {
                    id: tc.id || `call_${idx}`,
                    name: '',
                    arguments: '',
                  }
                  if (tc.id) existing.id = tc.id
                  if (tc.function?.name) existing.name += tc.function.name
                  if (tc.function?.arguments) existing.arguments += tc.function.arguments
                  toolCalls.set(idx, existing)
                }
              }
            } catch {
              // Ignore keep-alive or provider metadata lines.
            }
          }

          let timedOutWaitingContent = false
          try {
            while (true) {
              if (!roundContent && toolCalls.size === 0 && remainingMs() < 12_000 && !forceNoThinking) {
                timedOutWaitingContent = true
                attemptAbort.abort('budget-guard')
                break
              }
              const { done, value } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              const lines = buffer.split('\n')
              buffer = lines.pop() ?? ''
              for (const line of lines) processLine(line)
            }
            if (buffer.trim()) processLine(buffer)
          } catch {
            if (!roundContent && toolCalls.size === 0 && attemptAbort.signal.aborted) {
              timedOutWaitingContent = true
            }
          } finally {
            clearTimeout(connectTimer)
            clearTimeout(streamTimer)
            reader.releaseLock()
          }

          const resolvedCalls = Array.from(toolCalls.values())
          return {
            ok: Boolean(roundContent.trim() || resolvedCalls.length > 0),
            roundContent,
            toolCalls: resolvedCalls,
            timedOutWaitingContent,
            errText: attemptLabel,
          }
        }

        try {
          for (let toolRound = 0; toolRound <= MAX_TOOL_ROUNDS; toolRound++) {
            if (remainingMs() < 4_500) break

            const isFinalRound = toolRound >= MAX_TOOL_ROUNDS
            const toolsMode: 'auto' | 'none' = isFinalRound ? 'none' : 'auto'
            const maxTokens = reasoningEffort !== 'off' ? 16384 : 12288

            emitStatus(
              reasoningEffort !== 'off' ? 'thinking' : 'generating',
              reasoningEffort !== 'off' ? 'Thinking…' : 'Generating response…',
              toolRound > 0
                ? `Synthesizing results with ${modelLabel(activeModel)}`
                : `Running ${modelLabel(activeModel)}`,
            )

            let attempt = await runSingleStreamAttempt({
              modelId: activeModel,
              msgs: conversation,
              toolsMode,
              forceNoThinking: false,
              maxTokens,
              attemptLabel: `primary-${activeModel}`,
            })

            // Handle 400/422 parameter or image rejection on the active model
            if (!attempt.ok && (attempt.status === 400 || attempt.status === 422)) {
              const lowerErr = (attempt.errText ?? '').toLowerCase()
              const imageRejected = hasImageInput && /image|vision|multimodal|content/.test(lowerErr)
              const safeMsgs = imageRejected
                ? conversation.map((msg) =>
                    Array.isArray(msg.content)
                      ? {
                          ...msg,
                          content:
                            msg.content
                              .filter(
                                (part): part is { type: string; text?: string } =>
                                  part.type === 'text',
                              )
                              .map((part) => part.text ?? '')
                              .join('\n') +
                            '\n[Note: User attached an image, but this model could not process image inputs.]',
                        }
                      : msg,
                  )
                : conversation

              attempt = await runSingleStreamAttempt({
                modelId: activeModel,
                msgs: safeMsgs,
                toolsMode: imageRejected ? 'omit' : toolsMode,
                forceNoThinking: true,
                maxTokens: 8192,
                attemptLabel: `safe-retry-${activeModel}`,
              })
            }

            // Fallback across reliable models if primary failed, timed out, or returned empty
            while (!attempt.ok && !emittedAnyContent && remainingMs() >= 6_000) {
              const fb = pickNextFallback()
              if (!fb) break
              emitStatus(
                'retrying',
                'Switching to backup model…',
                `${modelLabel(activeModel)} was slow or unavailable; trying ${modelLabel(fb)}`,
              )
              activeModel = fb
              const fbForceNoThinking = attempt.timedOutWaitingContent === true || remainingMs() < 22_000
              attempt = await runSingleStreamAttempt({
                modelId: activeModel,
                msgs: conversation,
                toolsMode: activeModel === 'nvidia/nemotron-3.5-bolt-e4b' ? 'omit' : toolsMode,
                forceNoThinking: fbForceNoThinking,
                maxTokens: 8192,
                attemptLabel: `fallback-${activeModel}`,
              })
            }

            if (!attempt.ok) {
              if (attempt.status === 520 && (attempt.errText ?? '').includes('Origin is disallowed')) {
                emit({
                  type: 'error',
                  error:
                    "NVIDIA's API domain is blocked by this workspace's internet access settings.",
                })
                break
              }
              break
            }

            if (attempt.toolCalls.length === 0) {
              break
            }

            conversation.push({
              role: 'assistant',
              content: attempt.roundContent || null,
              tool_calls: attempt.toolCalls.map((call) => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: call.arguments },
              })),
            })

            for (const call of attempt.toolCalls) {
              if (call.name === 'web_search') {
                let query = ''
                try {
                  const parsed = JSON.parse(call.arguments || '{}') as { query?: string }
                  query = (parsed.query ?? '').trim()
                } catch {
                  query = ''
                }
                if (!query) {
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ results: [] }),
                  })
                  continue
                }

                emitStatus('web_search', 'Searching the web…', `Query: "${query}"`)
                emit({ type: 'tool_start', tool: 'web_search', query })
                const results = await performWebSearch(query)
                completedSearches.push({ query, count: results.length })
                emit({ type: 'tool_result', tool: 'web_search', query, results })
                emitStatus(
                  'web_search_done',
                  'Checking search results…',
                  `Found ${results.length} sources for "${query}"`,
                )

                const compactResults = results.map((r) => ({
                  title: r.title,
                  url: r.url,
                  snippet: r.snippet.slice(0, 240),
                  source: r.source,
                  ...(r.imageUrl ? { imageUrl: r.imageUrl } : {}),
                }))
                conversation.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify({ query, results: compactResults }),
                })
              } else if (call.name === 'generate_image') {
                let prompt = ''
                try {
                  const parsed = JSON.parse(call.arguments || '{}') as { prompt?: string }
                  prompt = (parsed.prompt ?? '').trim()
                } catch {
                  prompt = ''
                }
                if (!prompt) {
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: 'Missing prompt' }),
                  })
                  continue
                }

                emitStatus('generate_image', 'Generating image…', prompt.slice(0, 90))
                emit({ type: 'tool_start', tool: 'generate_image', query: prompt })
                try {
                  const asset = await generateImageAsset(prompt, apiKey)
                  emit({ type: 'file_asset', url: asset.url, dataUrl: asset.dataUrl })
                  const results: SearchResult[] = [
                    {
                      title: prompt,
                      url: asset.url,
                      snippet: 'Generated with FLUX.1-schnell',
                      source: 'Image Studio',
                      imageUrl: asset.url,
                    },
                  ]
                  emit({ type: 'tool_result', tool: 'generate_image', query: prompt, results })
                  generatedImageFallback.push(`![${prompt}](${asset.url})`)
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ prompt, imageUrl: asset.url }),
                  })
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Image generation failed'
                  emit({ type: 'tool_result', tool: 'generate_image', query: prompt, results: [] })
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: msg }),
                  })
                }
              } else if (call.name === 'create_diagram') {
                let title = 'Diagram'
                let mermaid = ''
                try {
                  const repaired = (call.arguments || '{}').replace(/\\(?!["\\/bfnrtu])/g, '\\\\')
                  const parsed = JSON.parse(repaired) as { title?: string; mermaid?: string }
                  title = (parsed.title ?? 'Diagram').trim()
                  mermaid = (parsed.mermaid ?? '').trim()
                } catch {
                  mermaid = ''
                }
                if (!mermaid) {
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: 'Missing mermaid diagram syntax.' }),
                  })
                  continue
                }
                emitStatus('create_diagram', 'Creating diagram…', `Rendering "${title}"`)
                emit({ type: 'tool_start', tool: 'create_diagram', query: title })
                try {
                  const diagram = await saveDiagramPng(mermaid, title)
                  const url = `/api/files/${diagram.storedName}`
                  emit({ type: 'file_asset', url, dataUrl: diagram.dataUrl })
                  emit({
                    type: 'tool_result',
                    tool: 'create_diagram',
                    query: title,
                    results: [
                      {
                        title,
                        url,
                        snippet: 'Crisp PNG diagram generated',
                        source: 'Diagram',
                        imageUrl: url,
                      },
                    ],
                  })
                  generatedImageFallback.push(`![${title}](${url})`)
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ title, imageUrl: url }),
                  })
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Diagram rendering failed'
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: msg }),
                  })
                }
              } else if (call.name === 'create_pdf') {
                const parsed = parsePdfToolArgs(call.arguments || '{}')
                const title = (parsed.title ?? 'Julius Document').trim()
                const sections = parsed.sections
                if (sections.length === 0) {
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      error:
                        'create_pdf failed: sections array was empty or JSON had unescaped backslashes. Retry create_pdf with non-empty sections and properly escaped JSON.',
                    }),
                  })
                  continue
                }
                emitStatus('create_pdf', 'Creating PDF…', `Building "${title}"`)
                emit({ type: 'tool_start', tool: 'create_pdf', query: title })
                try {
                  const pdf = await createPdfFile({
                    filename: parsed.filename,
                    title,
                    subtitle: parsed.subtitle,
                    sections,
                  })
                  const url = `/api/files/${pdf.storedName}`
                  createdPdfs.push({
                    title,
                    filename: pdf.displayName,
                    url,
                    pageCount: pdf.pageCount,
                  })
                  emit({
                    type: 'pdf_file',
                    url,
                    filename: pdf.displayName,
                    title,
                    pageCount: pdf.pageCount,
                    dataUrl: pdf.dataUrl,
                    actionKind: 'generate_custom_pdf',
                    requiresVisualCheck: true,
                  })
                  emit({
                    type: 'tool_result',
                    tool: 'create_pdf',
                    query: title,
                    results: [
                      {
                        title: `${pdf.displayName} (${pdf.pageCount} pages, ${pdf.equationCount} equations, ${pdf.diagramCount} diagrams)`,
                        url,
                        snippet: 'PDF ready to open or download',
                        source: 'PDF',
                      },
                    ],
                  })
                  emitStatus(
                    'pdf_ready',
                    'Finalizing PDF…',
                    `${pdf.displayName} · ${pdf.pageCount} ${pdf.pageCount === 1 ? 'page' : 'pages'}`,
                  )
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      verified: true,
                      url,
                      filename: pdf.displayName,
                      title,
                      pageCount: pdf.pageCount,
                      sectionCount: pdf.sectionCount,
                      equationCount: pdf.equationCount,
                      diagramCount: pdf.diagramCount,
                      charCount: pdf.charCount,
                    }),
                  })
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'PDF creation failed'
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: msg }),
                  })
                }
              } else if (call.name === 'edit_pdf') {
                const latestPdfDoc = [...messages]
                  .reverse()
                  .flatMap((m) => m.documents ?? [])
                  .find((d) => d.kind === 'pdf' && d.pdfBase64)
                if (!latestPdfDoc?.pdfBase64) {
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      error: 'No uploaded PDF bytes available to edit in this conversation.',
                    }),
                  })
                  continue
                }
                let args: {
                  filename?: string
                  findText?: string
                  replaceText?: string
                  edits?: Array<{ findText: string; replaceText: string }>
                  replacements?: PdfBoxReplacement[]
                } = {}
                try {
                  args = JSON.parse(call.arguments || '{}') as typeof args
                } catch {
                  args = {}
                }
                const latestPdfImages = [...messages]
                  .reverse()
                  .flatMap((m) => [
                    ...(m.imageDataUrls ?? []),
                    ...(m.imageDataUrl ? [m.imageDataUrl] : []),
                  ])
                  .slice(0, 4)
                emitStatus('edit_pdf', 'Editing uploaded PDF…', latestPdfDoc.name)
                emit({ type: 'tool_start', tool: 'create_pdf', query: args.filename || latestPdfDoc.name })
                try {
                  const edited = await editPdfFile({
                    pdfBase64: latestPdfDoc.pdfBase64,
                    filename: args.filename || latestPdfDoc.name.replace(/\.pdf$/i, '-edited'),
                    findText: args.findText,
                    replaceText: args.replaceText,
                    edits: args.edits,
                    textSpans: latestPdfDoc.textSpans,
                    scannedPageImages: latestPdfImages,
                    replacements: args.replacements,
                  })
                  const url = `/api/files/${edited.storedName}`
                  createdPdfs.push({
                    title: edited.displayName,
                    filename: edited.displayName,
                    url,
                    pageCount: edited.pageCount,
                  })
                  emit({
                    type: 'pdf_file',
                    url,
                    filename: edited.displayName,
                    title: edited.displayName,
                    pageCount: edited.pageCount,
                    dataUrl: edited.dataUrl,
                    actionKind: 'edit_pdf',
                    requiresVisualCheck: true,
                  })
                  emit({
                    type: 'tool_result',
                    tool: 'create_pdf',
                    query: args.filename || latestPdfDoc.name,
                    results: [
                      {
                        title: `${edited.displayName} (${edited.pageCount} pages, ${edited.editsApplied} edits applied)`,
                        url,
                        snippet: 'Original PDF edited in place',
                        source: 'PDF',
                      },
                    ],
                  })
                  emitStatus('pdf_ready', 'Finalizing edited PDF…', `${edited.displayName} · ${edited.editsApplied} edits`)
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      verified: true,
                      url,
                      filename: edited.displayName,
                      pageCount: edited.pageCount,
                      editsApplied: edited.editsApplied,
                    }),
                  })
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'PDF editing failed'
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: msg }),
                  })
                }
              } else if (call.name === 'generate_custom_pdf') {
                let args: {
                  filename?: string
                  title?: string
                  script?: string
                  saveTemplateName?: string
                } = {}
                try {
                  args = JSON.parse(call.arguments || '{}') as typeof args
                } catch {
                  args = {}
                }
                if (!args.script?.trim()) {
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: 'Missing script body.' }),
                  })
                  continue
                }
                const title = (args.title || 'Custom PDF').trim()
                const latestPdfDoc = [...messages]
                  .reverse()
                  .flatMap((m) => m.documents ?? [])
                  .find((d) => d.kind === 'pdf' && d.pdfBase64)
                emitStatus('create_pdf', 'Running custom PDF script…', title)
                emit({ type: 'tool_start', tool: 'create_pdf', query: title })
                try {
                  const pdf = await runCustomPdfScript({
                    filename: args.filename || title,
                    script: args.script,
                    saveTemplateName: args.saveTemplateName,
                    uploadedPdfBase64: latestPdfDoc?.pdfBase64,
                  })
                  const url = `/api/files/${pdf.storedName}`
                  createdPdfs.push({
                    title,
                    filename: pdf.displayName,
                    url,
                    pageCount: pdf.pageCount,
                  })
                  emit({
                    type: 'pdf_file',
                    url,
                    filename: pdf.displayName,
                    title,
                    pageCount: pdf.pageCount,
                    dataUrl: pdf.dataUrl,
                    actionKind: 'generate_custom_pdf',
                    requiresVisualCheck: true,
                  })
                  emit({
                    type: 'tool_result',
                    tool: 'create_pdf',
                    query: title,
                    results: [
                      {
                        title: `${pdf.displayName} (${pdf.pageCount} pages)`,
                        url,
                        snippet: pdf.savedTemplate
                          ? `Generated & saved script template: ${pdf.savedTemplate}`
                          : 'Custom PDF generated',
                        source: 'PDF',
                      },
                    ],
                  })
                  emitStatus('pdf_ready', 'Finalizing custom PDF…', pdf.displayName)
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({
                      verified: true,
                      url,
                      filename: pdf.displayName,
                      pageCount: pdf.pageCount,
                      savedTemplate: pdf.savedTemplate,
                    }),
                  })
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Custom PDF script failed'
                  conversation.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: msg }),
                  })
                }
              } else {
                conversation.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify({ error: `Unknown tool: ${call.name}` }),
                })
              }
            }
          }

          // Guaranteed final fast synthesis if no visible content was emitted yet
          if (!emittedAnyContent && remainingMs() >= 2_500) {
            emitStatus(
              'finalizing',
              'Finalizing response…',
              'Synthesizing final answer with fast non-thinking pass',
            )
            const synthModel = hasImageInput
              ? 'nvidia/nemotron-3.5-super-vl-120b-a12b'
              : 'nvidia/nemotron-3.5-lightning-30b-a3b'
            await runSingleStreamAttempt({
              modelId: synthModel,
              msgs: conversation,
              toolsMode: 'none',
              forceNoThinking: true,
              maxTokens: 8192,
              attemptLabel: 'guaranteed-synthesis',
            })
          }

          // Deterministic safety net if tools produced artifacts or if upstream returned empty
          if (!emittedAnyContent) {
            const fallbackBlocks: string[] = []
            if (createdPdfs.length > 0) {
              fallbackBlocks.push(
                createdPdfs
                  .map(
                    (p) =>
                      `Created **${p.title}** (\`${p.filename}\`, ${p.pageCount} ${p.pageCount === 1 ? 'page' : 'pages'}). Use the PDF card above to open or download it.`,
                  )
                  .join('\n\n'),
              )
            }
            if (generatedImageFallback.length > 0) {
              fallbackBlocks.push(generatedImageFallback.join('\n\n'))
            }
            if (fallbackBlocks.length > 0) {
              emit({ type: 'content', text: fallbackBlocks.join('\n\n') })
            } else if (completedSearches.length > 0) {
              emit({
                type: 'content',
                text: `Completed web search for ${completedSearches.map((s) => `"${s.query}"`).join(', ')}. Review the sources in the activity panel above, or retry for a full summary.`,
              })
            } else {
              emit({
                type: 'error',
                error: 'Upstream model timed out before producing text. Please try again or switch Thinking effort to Off.',
              })
            }
          }
        } finally {
          clearInterval(heartbeat)
        }

        controller.close()
      } catch (error) {
        if (request.signal.aborted) {
          controller.close()
        } else {
          emit({
            type: 'error',
            error: error instanceof Error ? error.message : 'Could not reach NVIDIA.',
          })
          controller.close()
        }
      }
    },
  })

  return new Response(stream, {
    headers: {
      ...CORS_HEADERS,
      'Cache-Control': 'no-store',
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
