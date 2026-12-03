'use client'

import katex from 'katex'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { copyToClipboard } from '@/lib/copy'

type ChartSpec = {
  type?: 'bar' | 'line' | 'pie' | 'scatter'
  title?: string
  xLabel?: string
  yLabel?: string
  labels?: string[]
  datasets?: Array<{
    label?: string
    data?: number[]
  }>
}

const CHART_COLORS = ['#d4a72c', '#3b82f6', '#10b981', '#ef4444', '#8b5cf6', '#f97316']

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    void copyToClipboard(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-graphite/70 bg-slate">
      <div className="flex items-center justify-between border-b border-graphite/60 bg-void/60 px-4 py-2">
        <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-titanium">
          {lang || 'code'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="rounded-lg border border-graphite/70 bg-slate px-2.5 py-1 text-[11px] font-medium text-alabaster transition hover:bg-gold hover:text-[#18181b]"
        >
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-6 text-alabaster">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function MathBlock({ expr }: { expr: string }) {
  const html = katex.renderToString(expr.trim(), {
    displayMode: true,
    throwOnError: false,
    strict: false,
  })
  return (
    <div
      className="my-3 overflow-x-auto py-1 text-center text-alabaster"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

function InlineMath({ expr }: { expr: string }) {
  const html = katex.renderToString(expr.trim(), {
    displayMode: false,
    throwOnError: false,
    strict: false,
  })
  return <span className="inline-block align-middle" dangerouslySetInnerHTML={{ __html: html }} />
}

function ChartBlock({ raw }: { raw: string }) {
  const [tab, setTab] = useState<'chart' | 'data'>('chart')
  let spec: ChartSpec | null = null
  try {
    spec = JSON.parse(raw) as ChartSpec
  } catch {
    spec = null
  }

  if (!spec || !Array.isArray(spec.datasets) || spec.datasets.length === 0) {
    return <CodeBlock code={raw} lang="json" />
  }

  const type = spec.type ?? 'bar'
  const labels = spec.labels ?? []
  const datasets = spec.datasets
    .map((d) => ({
      label: d.label,
      data: Array.isArray(d.data)
        ? d.data.map((v) => Number(v)).filter((v) => Number.isFinite(v))
        : [],
    }))
    .filter((d) => d.data.length > 0)
  const allValues = datasets.flatMap((d) => d.data)
  if (allValues.length === 0) {
    return <CodeBlock code={raw} lang="json" />
  }
  const maxVal = Math.max(1, ...allValues)
  const minVal = Math.min(0, ...allValues)
  const range = Math.max(1, maxVal - minVal)

  const W = 560
  const H = 280
  const pad = { top: 28, right: 24, bottom: 48, left: 52 }
  const plotW = W - pad.left - pad.right
  const plotH = H - pad.top - pad.bottom

  const renderSvg = () => {
    if (type === 'pie') {
      const data = datasets[0]?.data ?? []
      const total = Math.max(
        1,
        data.reduce((a, b) => a + Math.max(0, b), 0),
      )
      const cx = W / 2 - 40
      const cy = H / 2
      const r = 88
      let angle = -Math.PI / 2

      return (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[560px]">
          {data.map((val, idx) => {
            const slice = (Math.max(0, val) / total) * Math.PI * 2
            const x1 = cx + r * Math.cos(angle)
            const y1 = cy + r * Math.sin(angle)
            angle += slice
            const x2 = cx + r * Math.cos(angle)
            const y2 = cy + r * Math.sin(angle)
            const large = slice > Math.PI ? 1 : 0
            const d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`
            return (
              <path
                key={idx}
                d={d}
                fill={CHART_COLORS[idx % CHART_COLORS.length]}
                stroke="var(--color-slate)"
                strokeWidth="2"
              />
            )
          })}
          <g transform={`translate(${cx + r + 28}, ${cy - (data.length * 20) / 2})`}>
            {data.map((val, idx) => (
              <g key={idx} transform={`translate(0, ${idx * 22})`}>
                <rect width="12" height="12" rx="3" fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                <text x="18" y="10" fontSize="11" fill="currentColor" opacity="0.85">
                  {(labels[idx] ?? `Item ${idx + 1}`).slice(0, 18)} ({val})
                </text>
              </g>
            ))}
          </g>
        </svg>
      )
    }

    const pointCount = Math.max(labels.length, ...datasets.map((d) => d.data?.length ?? 0), 1)
    const ticks = 4

    return (
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[560px]">
        {Array.from({ length: ticks + 1 }).map((_, idx) => {
          const y = pad.top + (plotH * idx) / ticks
          const tickVal = Math.round(maxVal - (range * idx) / ticks)
          return (
            <g key={idx}>
              <line
                x1={pad.left}
                y1={y}
                x2={W - pad.right}
                y2={y}
                stroke="currentColor"
                strokeOpacity="0.12"
                strokeDasharray="3 3"
              />
              <text
                x={pad.left - 8}
                y={y + 4}
                textAnchor="end"
                fontSize="10"
                fill="currentColor"
                opacity="0.6"
              >
                {tickVal}
              </text>
            </g>
          )
        })}

        <line
          x1={pad.left}
          y1={pad.top + plotH}
          x2={W - pad.right}
          y2={pad.top + plotH}
          stroke="currentColor"
          strokeOpacity="0.25"
        />

        {type === 'bar' &&
          datasets.map((dataset, dIdx) => {
            const groupW = plotW / pointCount
            const barW = Math.max(8, Math.min(34, (groupW * 0.72) / datasets.length))
            const groupOffset = (groupW - barW * datasets.length) / 2
            return (dataset.data ?? []).map((val, idx) => {
              const barH = ((val - minVal) / range) * plotH
              const x = pad.left + idx * groupW + groupOffset + dIdx * barW
              const y = pad.top + plotH - barH
              return (
                <g key={`${dIdx}-${idx}`}>
                  <rect
                    x={x}
                    y={y}
                    width={barW - 2}
                    height={Math.max(2, barH)}
                    rx="4"
                    fill={CHART_COLORS[dIdx % CHART_COLORS.length]}
                  />
                  <text
                    x={x + (barW - 2) / 2}
                    y={y - 5}
                    textAnchor="middle"
                    fontSize="10"
                    fill="currentColor"
                    opacity="0.7"
                  >
                    {val}
                  </text>
                </g>
              )
            })
          })}

        {(type === 'line' || type === 'scatter') &&
          datasets.map((dataset, dIdx) => {
            const pts = (dataset.data ?? []).map((val, idx) => {
              const x =
                pointCount === 1
                  ? pad.left + plotW / 2
                  : pad.left + (idx / (pointCount - 1)) * plotW
              const y = pad.top + plotH - ((val - minVal) / range) * plotH
              return { x, y, val }
            })
            const poly = pts.map((p) => `${p.x},${p.y}`).join(' ')
            const color = CHART_COLORS[dIdx % CHART_COLORS.length]
            return (
              <g key={dIdx}>
                {type === 'line' && pts.length > 1 && (
                  <polyline fill="none" stroke={color} strokeWidth="2.5" points={poly} />
                )}
                {pts.map((p, idx) => (
                  <g key={idx}>
                    <circle cx={p.x} cy={p.y} r="4.5" fill={color} />
                    <text
                      x={p.x}
                      y={p.y - 8}
                      textAnchor="middle"
                      fontSize="10"
                      fill="currentColor"
                      opacity="0.7"
                    >
                      {p.val}
                    </text>
                  </g>
                ))}
              </g>
            )
          })}

        {labels.slice(0, pointCount).map((lbl, idx) => {
          const x =
            type === 'bar'
              ? pad.left + (idx + 0.5) * (plotW / pointCount)
              : pointCount === 1
                ? pad.left + plotW / 2
                : pad.left + (idx / (pointCount - 1)) * plotW
          return (
            <text
              key={idx}
              x={x}
              y={pad.top + plotH + 18}
              textAnchor="middle"
              fontSize="10"
              fill="currentColor"
              opacity="0.7"
            >
              {lbl.slice(0, 12)}
            </text>
          )
        })}

        {spec.xLabel && (
          <text
            x={pad.left + plotW / 2}
            y={H - 6}
            textAnchor="middle"
            fontSize="11"
            fill="currentColor"
            opacity="0.65"
          >
            {spec.xLabel}
          </text>
        )}
        {spec.yLabel && (
          <text
            x={14}
            y={pad.top + plotH / 2}
            textAnchor="middle"
            fontSize="11"
            fill="currentColor"
            opacity="0.65"
            transform={`rotate(-90 14 ${pad.top + plotH / 2})`}
          >
            {spec.yLabel}
          </text>
        )}
      </svg>
    )
  }

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-graphite/70 bg-slate">
      <div className="flex items-center justify-between border-b border-graphite/60 px-4 py-2.5">
        <span className="text-xs font-bold text-alabaster">{spec.title || 'Chart'}</span>
        <div className="flex items-center gap-1 rounded-lg border border-graphite/60 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setTab('chart')}
            className={`rounded-md px-2.5 py-1 transition ${
              tab === 'chart'
                ? 'bg-gold font-bold text-[#18181b]'
                : 'text-titanium hover:text-alabaster'
            }`}
          >
            Plot
          </button>
          <button
            type="button"
            onClick={() => setTab('data')}
            className={`rounded-md px-2.5 py-1 transition ${
              tab === 'data'
                ? 'bg-gold font-bold text-[#18181b]'
                : 'text-titanium hover:text-alabaster'
            }`}
          >
            Data
          </button>
        </div>
      </div>
      {tab === 'chart' ? (
        <div className="p-4 text-alabaster">
          {renderSvg()}
          {datasets.length > 1 && type !== 'pie' && (
            <div className="mt-2 flex flex-wrap gap-3 text-xs text-titanium">
              {datasets.map((d, idx) => (
                <span key={idx} className="inline-flex items-center gap-1.5">
                  <span
                    className="size-2.5 rounded-full"
                    style={{ background: CHART_COLORS[idx % CHART_COLORS.length] }}
                  />
                  {d.label || `Series ${idx + 1}`}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <pre className="overflow-x-auto p-4 font-mono text-xs leading-6 text-alabaster">
          <code>{raw}</code>
        </pre>
      )}
    </div>
  )
}

function MermaidBlock({ code }: { code: string }) {
  const id = useId().replace(/:/g, '')
  const [svg, setSvg] = useState('')
  const [error, setError] = useState(false)
  const [tab, setTab] = useState<'diagram' | 'code'>('diagram')

  useEffect(() => {
    let cancelled = false
    async function render() {
      try {
        const mermaidUrl = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs'
        const mod = (await import(/* webpackIgnore: true */ mermaidUrl)) as {
          default: {
            initialize: (cfg: Record<string, unknown>) => void
            render: (id: string, text: string) => Promise<{ svg: string }>
          }
        }
        const isLight = document.documentElement.getAttribute('data-theme') === 'light'
        mod.default.initialize({
          startOnLoad: false,
          theme: isLight ? 'neutral' : 'dark',
          securityLevel: 'loose',
        })
        let result: { svg: string }
        try {
          result = await mod.default.render(`mermaid-${id}`, code)
        } catch {
          // Quote unquoted labels containing special characters like ||, (), or ^
          const sanitized = code.replace(/\[([^\]"]+)\]/g, '["$1"]')
          result = await mod.default.render(`mermaid-${id}-s`, sanitized)
        }
        if (!cancelled) {
          setSvg(result.svg)
          setError(false)
        }
      } catch {
        if (!cancelled) setError(true)
      }
    }
    void render()
    return () => {
      cancelled = true
    }
  }, [code, id])

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-graphite/70 bg-slate">
      <div className="flex items-center justify-between border-b border-graphite/60 px-4 py-2.5">
        <span className="text-xs font-bold text-alabaster">Diagram</span>
        <div className="flex items-center gap-1 rounded-lg border border-graphite/60 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setTab('diagram')}
            className={`rounded-md px-2.5 py-1 transition ${
              tab === 'diagram'
                ? 'bg-gold font-bold text-[#18181b]'
                : 'text-titanium hover:text-alabaster'
            }`}
          >
            Diagram
          </button>
          <button
            type="button"
            onClick={() => setTab('code')}
            className={`rounded-md px-2.5 py-1 transition ${
              tab === 'code'
                ? 'bg-gold font-bold text-[#18181b]'
                : 'text-titanium hover:text-alabaster'
            }`}
          >
            Code
          </button>
        </div>
      </div>
      {tab === 'diagram' && !error && svg ? (
        <div
          className="overflow-x-auto p-4 [&_svg]:mx-auto [&_svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <pre className="overflow-x-auto p-4 font-mono text-xs leading-6 text-alabaster">
          <code>{code}</code>
        </pre>
      )}
    </div>
  )
}

function ArtifactBlock({ code, lang }: { code: string; lang: string }) {
  const [tab, setTab] = useState<'preview' | 'code'>('preview')
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)

  const katexTags =
    '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">' +
    '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>' +
    '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js" onload="renderMathInElement(document.body,{delimiters:[{left:\'$$\',right:\'$$\',display:true},{left:\'$\',right:\'$\',display:false}]});"></script>'

  const doc =
    lang === 'svg'
      ? `<!DOCTYPE html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff;">${code}</body></html>`
      : code.includes('<html')
        ? code.replace('</head>', `${katexTags}</head>`)
        : `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${katexTags}<style>body{font-family:system-ui,sans-serif;margin:16px;color:#18181b;background:#ffffff;}</style></head><body>${code}</body></html>`

  return (
    <>
      <div className="my-3 overflow-hidden rounded-2xl border border-graphite/70 bg-slate">
        <div className="flex items-center justify-between border-b border-graphite/60 px-4 py-2.5">
          <span className="text-xs font-bold text-alabaster">Interactive UI Artifact</span>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-graphite/60 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setTab('preview')}
                className={`rounded-md px-2.5 py-1 transition ${
                  tab === 'preview'
                    ? 'bg-gold font-bold text-[#18181b]'
                    : 'text-titanium hover:text-alabaster'
                }`}
              >
                Preview
              </button>
              <button
                type="button"
                onClick={() => setTab('code')}
                className={`rounded-md px-2.5 py-1 transition ${
                  tab === 'code'
                    ? 'bg-gold font-bold text-[#18181b]'
                    : 'text-titanium hover:text-alabaster'
                }`}
              >
                Code
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                void copyToClipboard(code)
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}
              className="rounded-lg border border-graphite/60 bg-slate px-2.5 py-1 text-[11px] font-medium text-alabaster transition hover:bg-void"
            >
              {copied ? 'Copied!' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="rounded-lg border border-graphite/60 bg-slate px-2.5 py-1 text-[11px] font-medium text-alabaster transition hover:bg-void"
            >
              Expand
            </button>
          </div>
        </div>
        {tab === 'preview' ? (
          <iframe
            title="Julius UI Artifact"
            srcDoc={doc}
            sandbox="allow-scripts"
            className="h-[340px] w-full bg-white"
          />
        ) : (
          <pre className="max-h-[340px] overflow-auto p-4 font-mono text-xs leading-6 text-alabaster">
            <code>{code}</code>
          </pre>
        )}
      </div>

      {expanded && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setExpanded(false)}
        >
          <div
            className="flex h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-graphite bg-slate shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-graphite/60 px-4 py-3">
              <span className="text-sm font-bold text-alabaster">Artifact Preview</span>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="rounded-lg bg-gold px-3 py-1.5 text-xs font-bold text-[#18181b]"
              >
                Close
              </button>
            </div>
            <iframe
              title="Julius Artifact Fullscreen"
              srcDoc={doc}
              sandbox="allow-scripts"
              className="w-full flex-1 bg-white"
            />
          </div>
        </div>
      )}
    </>
  )
}

function ImageCard({
  src,
  alt,
  onOpenImage,
}: {
  src: string
  alt: string
  onOpenImage?: (src: string, alt: string) => void
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  const downloadHref = src.includes('/api/files/') && !src.includes('?') ? `${src}?download=1` : src
  return (
    <figure className="my-3 max-w-md overflow-hidden rounded-2xl border border-graphite/70 bg-slate">
      {onOpenImage ? (
        <button
          type="button"
          onClick={() => onOpenImage(src, alt || 'Image')}
          className="group relative block w-full text-left"
          aria-label={`Open ${alt || 'image'}`}
        >
          <img
            src={src}
            alt={alt}
            loading="lazy"
            onError={() => setFailed(true)}
            className="max-h-80 w-full object-cover transition duration-200 group-hover:brightness-95"
          />
          <span className="pointer-events-none absolute right-2.5 top-2.5 rounded-md bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white opacity-0 transition group-hover:opacity-100">
            Open
          </span>
        </button>
      ) : (
        <a href={src} target="_blank" rel="noreferrer" className="block">
          <img
            src={src}
            alt={alt}
            loading="lazy"
            onError={() => setFailed(true)}
            className="max-h-80 w-full object-cover"
          />
        </a>
      )}
      <figcaption className="flex items-center justify-between gap-2 border-t border-graphite/50 px-3 py-2 text-xs text-titanium">
        <span className="truncate">{alt || 'Image'}</span>
        <a
          href={downloadHref}
          download
          target="_blank"
          rel="noreferrer"
          className="shrink-0 rounded-md border border-graphite/70 px-2 py-0.5 text-[11px] font-medium text-alabaster transition hover:bg-gold hover:text-[#18181b]"
        >
          Download
        </a>
      </figcaption>
    </figure>
  )
}

function renderInline(text: string): ReactNode[] {
  const normalized = text.replace(/<br\s*\/?>/gi, '\n')
  if (normalized.includes('\n')) {
    const segs = normalized.split('\n')
    const out: ReactNode[] = []
    segs.forEach((seg, idx) => {
      if (idx > 0) out.push(<br key={`br-${idx}`} />)
      out.push(...renderInline(seg))
    })
    return out
  }
  const parts: ReactNode[] = []
  const pattern =
    /(`[^`]+`|\$\$[^\n]+?\$\$|\$(?!\s)[^$\n]+?(?<!\s)\$|\\\([^\n]+?\\\)|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index))
    }
    const token = match[0]
    if (token.startsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded-md bg-void px-1.5 py-0.5 font-mono text-[13px] text-alabaster"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('$$') && token.endsWith('$$')) {
      parts.push(<MathBlock key={key++} expr={token.slice(2, -2)} />)
    } else if (token.startsWith('$') && token.endsWith('$')) {
      parts.push(<InlineMath key={key++} expr={token.slice(1, -1)} />)
    } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
      parts.push(<InlineMath key={key++} expr={token.slice(2, -2)} />)
    } else if (token.startsWith('**')) {
      parts.push(
        <strong key={key++} className="font-bold text-alabaster">
          {renderInline(token.slice(2, -2))}
        </strong>,
      )
    } else if (token.startsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {renderInline(token.slice(1, -1))}
        </em>,
      )
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      if (m) {
        parts.push(
          <a
            key={key++}
            href={m[2]}
            target="_blank"
            rel="noreferrer"
            className="underline decoration-titanium/50 underline-offset-2 hover:text-alabaster"
          >
            {m[1]}
          </a>,
        )
      } else {
        parts.push(token)
      }
    }
    last = pattern.lastIndex
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

function MarkdownSegment({
  text,
  onOpenImage,
}: {
  text: string
  onOpenImage?: (src: string, alt: string) => void
}) {
  // Pre-extract multi-line $$...$$ and \[...\] display math blocks before line splitting
  const chunks = text.split(/(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\])/g)
  if (chunks.length > 1) {
    return (
      <div className="space-y-2.5 text-[15px] text-alabaster/95">
        {chunks.map((chunk, idx) => {
          if (!chunk.trim()) return null
          if (
            (chunk.startsWith('$$') && chunk.endsWith('$$')) ||
            (chunk.startsWith('\\[') && chunk.endsWith('\\]'))
          ) {
            return <MathBlock key={idx} expr={chunk.slice(2, -2)} />
          }
          return <MarkdownSegment key={idx} text={chunk} onOpenImage={onOpenImage} />
        })}
      </div>
    )
  }

  const lines = text.split('\n')
  const elements: ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    if (trimmed === '$$' || trimmed === '\\[') {
      const closeDelim = trimmed === '$$' ? '$$' : '\\]'
      const mathLines: string[] = []
      i++
      while (i < lines.length && lines[i].trim() !== closeDelim) {
        mathLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      elements.push(<MathBlock key={key++} expr={mathLines.join('\n')} />)
      continue
    }

    const singleMath = trimmed.match(/^\$\$(.+)\$\$$/) || trimmed.match(/^\\\[(.+)\\\]$/)
    if (singleMath) {
      elements.push(<MathBlock key={key++} expr={singleMath[1]} />)
      i++
      continue
    }

    const imgMatch = trimmed.match(
      /^!\[([^\]]*)\]\(\s*((?:https?:\/\/|\/api\/files\/|blob:|data:image\/)[^)\s]+)\s*\)$/,
    )
    if (imgMatch) {
      elements.push(
        <ImageCard key={key++} alt={imgMatch[1]} src={imgMatch[2]} onOpenImage={onOpenImage} />,
      )
      i++
      continue
    }

    if (/^---+$/.test(trimmed)) {
      elements.push(<hr key={key++} className="my-4 border-graphite/70" />)
      i++
      continue
    }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (hMatch) {
      const level = hMatch[1].length
      const cls =
        level === 1
          ? 'text-[22px] font-bold tracking-tight text-alabaster mt-5 mb-2'
          : level === 2
            ? 'text-[18px] font-bold tracking-tight text-alabaster mt-4 mb-1.5'
            : level === 3
              ? 'text-[16px] font-bold text-alabaster mt-3.5 mb-1'
              : 'text-[15px] font-bold text-alabaster mt-3 mb-1'
      elements.push(
        <div key={key++} className={cls}>
          {renderInline(hMatch[2])}
        </div>,
      )
      i++
      continue
    }

    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2))
        i++
      }
      elements.push(
        <blockquote
          key={key++}
          className="border-l-2 border-gold pl-3.5 text-titanium italic leading-7"
        >
          {renderInline(quoteLines.join(' '))}
        </blockquote>,
      )
      continue
    }

    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())
    ) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim())
      const headers = parseRow(trimmed)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]))
        i++
      }
      elements.push(
        <div key={key++} className="my-3 overflow-x-auto rounded-xl border border-graphite/70 bg-slate">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-graphite/70 bg-void/60">
                {headers.map((h, idx) => (
                  <th key={idx} className="px-3.5 py-2 font-bold text-alabaster">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-t border-graphite/50">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3.5 py-2 text-alabaster/90">
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      const items: string[] = []
      while (
        i < lines.length &&
        (lines[i].trim().startsWith('- ') || lines[i].trim().startsWith('* '))
      ) {
        items.push(lines[i].trim().slice(2))
        i++
      }
      elements.push(
        <ul key={key++} className="list-disc space-y-1.5 pl-5 leading-7">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>,
      )
      continue
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i++
      }
      elements.push(
        <ol key={key++} className="list-decimal space-y-1.5 pl-5 leading-7">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>,
      )
      continue
    }

    elements.push(
      <p key={key++} className="leading-7">
        {renderInline(line)}
      </p>,
    )
    i++
  }

  return <div className="space-y-2.5 text-[15px] text-alabaster/95">{elements}</div>
}

export function RichMessage({
  text,
  onOpenImage,
}: {
  text: string
  onOpenImage?: (src: string, alt: string) => void
}) {
  const blocks = text.split(/```/)
  return (
    <div className="space-y-3">
      {blocks.map((block, index) => {
        if (index % 2 === 0) {
          return block.trim() ? (
            <MarkdownSegment key={index} text={block} onOpenImage={onOpenImage} />
          ) : null
        }
        const firstNewline = block.indexOf('\n')
        const lang = (firstNewline >= 0 ? block.slice(0, firstNewline) : '').trim().toLowerCase()
        const code = firstNewline >= 0 ? block.slice(firstNewline + 1) : block

        if (lang === 'chart' || lang === 'plot') {
          return <ChartBlock key={index} raw={code.trim()} />
        }
        if (lang === 'mermaid') {
          return <MermaidBlock key={index} code={code.trim()} />
        }
        if (lang === 'artifact-html' || lang === 'html' || lang === 'svg') {
          return <ArtifactBlock key={index} code={code.trim()} lang={lang} />
        }
        return <CodeBlock key={index} code={code} lang={lang} />
      })}
    </div>
  )
}
