'use client'

import { jsPDF } from 'jspdf'

export type ConnectionMode = 'auto' | 'backend' | 'openai'

export type ConnectionConfig = {
  mode: ConnectionMode
  backendUrl: string
  apiBaseUrl: string
  apiKey: string
  directModel: string
}

export type ClientSearchHit = {
  title: string
  url: string
  snippet?: string
  source?: string
  imageUrl?: string
}

export type ClientPdfAttachment = {
  url: string
  filename: string
  title: string
  pageCount: number
}

export const CONNECTION_KEY = 'julius-connection-v1'
export const DEFAULT_CONNECTION: ConnectionConfig = {
  mode: 'auto',
  backendUrl: '',
  apiBaseUrl: 'https://openrouter.ai/api/v1',
  apiKey: '',
  directModel: 'meta-llama/llama-3.3-70b-instruct:free',
}

export const IS_STATIC_EXPORT = process.env.NEXT_PUBLIC_STATIC_EXPORT === '1'
export const GITHUB_REPO_URL = 'https://github.com/LumenAgent/Julius-Web'
export const GITHUB_CODESPACES_URL = 'https://github.com/codespaces/new?repo=LumenAgent/Julius-Web'

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
    }
  } catch {
    // Ignore invalid URL
  }
  return ''
}

export function resolveBackendFileUrl(url: string, backendBase: string): string {
  if (!backendBase || !url.startsWith('/api/files/')) return url
  return `${backendBase}${url}`
}

export function rewriteMarkdownFileUrls(markdown: string, backendBase: string): string {
  if (!backendBase) return markdown
  return markdown.replace(/\]\(\s*(\/api\/files\/[^)\s]+)\s*\)/g, `](${backendBase}$1)`)
}

export function hasConfiguredAi(conn: ConnectionConfig): boolean {
  if (conn.mode === 'backend') return Boolean(normalizeBaseUrl(conn.backendUrl))
  if (conn.mode === 'openai') return Boolean(normalizeBaseUrl(conn.apiBaseUrl) && conn.directModel.trim())
  if (IS_STATIC_EXPORT) {
    return Boolean(normalizeBaseUrl(conn.backendUrl))
  }
  return true
}

export function getActiveBackendBase(conn: ConnectionConfig): string {
  const custom = normalizeBaseUrl(conn.backendUrl)
  if (conn.mode === 'backend') return custom
  if (conn.mode === 'auto' && IS_STATIC_EXPORT) return custom
  return ''
}

async function clientWebSearch(query: string): Promise<ClientSearchHit[]> {
  const hits: ClientSearchHit[] = []
  try {
    const wikiRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=4&prop=pageimages|extracts&piprop=thumbnail&pithumbsize=480&exintro=1&explaintext=1&exsentences=2&format=json&origin=*`,
      { signal: AbortSignal.timeout(4500) },
    )
    if (wikiRes.ok) {
      const data = (await wikiRes.json()) as {
        query?: {
          pages?: Record<
            string,
            { pageid: number; title: string; extract?: string; thumbnail?: { source?: string } }
          >
        }
      }
      for (const page of Object.values(data.query?.pages ?? {}).slice(0, 4)) {
        hits.push({
          title: page.title,
          url: `https://en.wikipedia.org/?curid=${page.pageid}`,
          snippet: page.extract || page.title,
          source: 'Wikipedia',
          imageUrl: page.thumbnail?.source,
        })
      }
    }
  } catch {
    // Ignore search failure
  }

  try {
    const ddgRes = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      { signal: AbortSignal.timeout(3500) },
    )
    if (ddgRes.ok) {
      const data = (await ddgRes.json()) as {
        Heading?: string
        AbstractText?: string
        AbstractURL?: string
      }
      if (data.AbstractText) {
        hits.push({
          title: data.Heading || query,
          url: data.AbstractURL || 'https://duckduckgo.com',
          snippet: data.AbstractText,
          source: 'DuckDuckGo',
        })
      }
    }
  } catch {
    // Ignore search failure
  }
  return hits.slice(0, 6)
}

function createClientPdfBlob(input: {
  filename?: string
  title: string
  subtitle?: string
  sections: Array<{ heading?: string; body: string }>
}): ClientPdfAttachment {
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

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.setTextColor(24, 24, 27)
  const titleLines = doc.splitTextToSize(input.title || 'Julius Document', maxWidth) as string[]
  ensureSpace(titleLines.length * 24 + 12)
  doc.text(titleLines, margin, y)
  y += titleLines.length * 24 + 4

  if (input.subtitle?.trim()) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(11)
    doc.setTextColor(100, 100, 107)
    const subLines = doc.splitTextToSize(input.subtitle.trim(), maxWidth) as string[]
    ensureSpace(subLines.length * 16 + 10)
    doc.text(subLines, margin, y)
    y += subLines.length * 16 + 6
  }

  doc.setDrawColor(200, 184, 150)
  doc.setLineWidth(1.2)
  doc.line(margin, y, pageWidth - margin, y)
  y += 22

  for (const section of input.sections) {
    if (section.heading?.trim()) {
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(13)
      doc.setTextColor(24, 24, 27)
      const hLines = doc.splitTextToSize(section.heading.trim(), maxWidth) as string[]
      ensureSpace(hLines.length * 18 + 16)
      doc.text(hLines, margin, y)
      y += hLines.length * 18 + 6
    }
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10.5)
    doc.setTextColor(45, 45, 50)
    const clean = (section.body || '').replace(/\*\*([^*]+)\*\*/g, '$1')
    for (const para of clean.split('\n')) {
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
    y += 10
  }

  const pageCount = doc.getNumberOfPages()
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(134, 134, 139)
    doc.text(`Generated by Julius · Page ${p} of ${pageCount}`, margin, pageHeight - 28)
  }

  const baseSlug =
    (input.filename || input.title || 'julius-document')
      .toLowerCase()
      .replace(/\.pdf$/i, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'julius-document'

  const blob = doc.output('blob')
  const url = URL.createObjectURL(blob)
  return {
    url,
    filename: `${baseSlug}.pdf`,
    title: input.title || 'Julius Document',
    pageCount,
  }
}

export async function streamDirectOpenAiChat(params: {
  conn: ConnectionConfig
  messages: Array<{ role: 'user' | 'assistant'; text: string; imageDataUrl?: string }>
  tone: string
  customInstructions?: string
  memoryContext?: string
  signal: AbortSignal
  onThinking: (text: string) => void
  onContent: (text: string) => void
  onToolStart: (tool: string, query: string) => void
  onToolResult: (tool: string, query: string, results: ClientSearchHit[]) => void
  onPdfFile: (pdf: ClientPdfAttachment) => void
}) {
  const base = normalizeBaseUrl(params.conn.apiBaseUrl)
  if (!base) throw new Error('Enter a valid OpenAI-compatible API Base URL in Settings → Connection.')
  const modelId = params.conn.directModel.trim()
  if (!modelId) throw new Error('Enter a model ID in Settings → Connection.')

  const today = new Date().toISOString().slice(0, 10)
  const conversation: Array<Record<string, unknown>> = [
    {
      role: 'system',
      content:
        `You are Julius, a rigorous, visual, and practical conversational AI assistant. Today's date is ${today}. Use a ${params.tone.toLowerCase()} tone.\n\n` +
        'You can output:\n' +
        '- ```chart JSON blocks (`{"type":"bar"|"line"|"pie"|"scatter","title":"...","labels":[...],"datasets":[{"label":"...","data":[...]}]}`)\n' +
        '- ```mermaid diagram blocks\n' +
        '- ```artifact-html self-contained interactive UI previews\n' +
        '- Clean LaTeX math (`$...$` inline, `$$...$$` display)\n' +
        (params.memoryContext ? `\nPrior Conversation Memory:\n${params.memoryContext}` : '') +
        (params.customInstructions ? `\n\nUser Custom Instructions:\n${params.customInstructions}` : ''),
    },
    ...params.messages.map((m) => ({
      role: m.role,
      content: m.imageDataUrl
        ? [
            { type: 'text', text: m.text },
            { type: 'image_url', image_url: { url: m.imageDataUrl } },
          ]
        : m.text,
    })),
  ]

  const tools = [
    {
      type: 'function',
      function: {
        name: 'web_search',
        description: 'Search Wikipedia and DuckDuckGo for facts and references.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_pdf',
        description: 'Generate a downloadable PDF document directly in the browser.',
        parameters: {
          type: 'object',
          properties: {
            filename: { type: 'string' },
            title: { type: 'string' },
            subtitle: { type: 'string' },
            sections: {
              type: 'array',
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
    },
  ]

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (params.conn.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.conn.apiKey.trim()}`
  }

  for (let round = 0; round <= 2; round++) {
    let res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelId,
        messages: conversation,
        tools: round < 2 ? tools : undefined,
        stream: true,
        temperature: 0.5,
      }),
      signal: params.signal,
    })

    if ((res.status === 400 || res.status === 422) && round === 0) {
      res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelId,
          messages: conversation,
          stream: true,
          temperature: 0.5,
        }),
        signal: params.signal,
      })
    }

    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '')
      throw new Error(detail ? `API error (${res.status}): ${detail.slice(0, 180)}` : `API error (${res.status})`)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let roundContent = ''
    const toolCalls = new Map<number, { id: string; name: string; arguments: string }>()

    const handleLine = (line: string) => {
      const raw = line.trim().replace(/^data:\s*/, '')
      if (!raw || raw === '[DONE]') return
      try {
        const parsed = JSON.parse(raw) as {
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
        const delta = parsed.choices?.[0]?.delta
        if (!delta) return
        const reasoning = delta.reasoning_content ?? delta.reasoning
        if (reasoning) params.onThinking(reasoning)
        if (delta.content) {
          roundContent += delta.content
          params.onContent(delta.content)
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
        // Ignore SSE comments/keepalive
      }
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) handleLine(line)
    }
    if (buffer.trim()) handleLine(buffer)

    if (toolCalls.size === 0) break

    const calls = Array.from(toolCalls.values())
    conversation.push({
      role: 'assistant',
      content: roundContent || null,
      tool_calls: calls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: c.arguments },
      })),
    })

    for (const c of calls) {
      if (c.name === 'web_search') {
        let query = ''
        try {
          query = String((JSON.parse(c.arguments || '{}') as { query?: string }).query ?? '').trim()
        } catch {
          query = ''
        }
        if (query) {
          params.onToolStart('web_search', query)
          const results = await clientWebSearch(query)
          params.onToolResult('web_search', query, results)
          conversation.push({
            role: 'tool',
            tool_call_id: c.id,
            content: JSON.stringify({ query, results }),
          })
        } else {
          conversation.push({ role: 'tool', tool_call_id: c.id, content: '{"results":[]}' })
        }
      } else if (c.name === 'create_pdf') {
        try {
          const args = JSON.parse(c.arguments || '{}') as {
            filename?: string
            title?: string
            subtitle?: string
            sections?: Array<{ heading?: string; body: string }>
          }
          const sections = Array.isArray(args.sections) ? args.sections : []
          const title = (args.title || 'Julius Document').trim()
          params.onToolStart('create_pdf', title)
          const pdf = createClientPdfBlob({
            filename: args.filename,
            title,
            subtitle: args.subtitle,
            sections,
          })
          params.onPdfFile(pdf)
          params.onToolResult('create_pdf', title, [
            { title: `${pdf.filename} (${pdf.pageCount} pages)`, url: pdf.url, source: 'PDF' },
          ])
          conversation.push({
            role: 'tool',
            tool_call_id: c.id,
            content: JSON.stringify({ verified: true, filename: pdf.filename, pageCount: pdf.pageCount }),
          })
        } catch {
          conversation.push({
            role: 'tool',
            tool_call_id: c.id,
            content: JSON.stringify({ error: 'Invalid PDF parameters' }),
          })
        }
      } else {
        conversation.push({
          role: 'tool',
          tool_call_id: c.id,
          content: JSON.stringify({ error: `Unsupported client tool: ${c.name}` }),
        })
      }
    }
  }
}

export function exportThreadToMarkdown(thread: {
  title: string
  updatedAt: number
  messages: Array<{ role: 'user' | 'assistant'; text: string; imageName?: string }>
}): string {
  const dateStr = new Date(thread.updatedAt).toLocaleString()
  const lines = [`# ${thread.title}`, '', `_Exported from Julius Web on ${dateStr}_`, '']
  for (const m of thread.messages) {
    lines.push(`## ${m.role === 'user' ? 'User' : 'Julius'}`, '')
    if (m.imageName) lines.push(`_Attached image: ${m.imageName}_`, '')
    lines.push(m.text, '')
  }
  return lines.join('\n')
}

export function triggerFileDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
