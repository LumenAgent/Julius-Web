'use client'

import Image from 'next/image'
import { useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type ReactNode } from 'react'
import { CameraModal } from './CameraModal'
import { JuliusBrand } from './JuliusLogo'
import { RichMessage } from './RichMessage'
import { copyToClipboard } from '@/lib/copy'
import {
  CONNECTION_KEY,
  DEFAULT_CONNECTION,
  GITHUB_CODESPACES_URL,
  GITHUB_REPO_URL,
  IS_STATIC_EXPORT,
  exportThreadToMarkdown,
  getActiveBackendBase,
  hasConfiguredAi,
  normalizeBaseUrl,
  resolveBackendFileUrl,
  rewriteMarkdownFileUrls,
  streamDirectOpenAiChat,
  triggerFileDownload,
  type ConnectionConfig,
  type ConnectionMode,
} from '@/lib/client-ai'
import * as I from './icons'

type SearchHit = {
  title: string
  url: string
  snippet?: string
  source?: string
  imageUrl?: string
}

type SearchAction = {
  query: string
  tool?: string
  status: 'searching' | 'done'
  results: SearchHit[]
}

type PdfAttachment = {
  url: string
  filename: string
  title: string
  pageCount: number
}

type Message = {
  id: string
  role: 'user' | 'assistant'
  text: string
  imageDataUrl?: string
  imageName?: string
  activity?: {
    thinkingText?: string
    searches?: SearchAction[]
    pdfs?: PdfAttachment[]
    durationMs?: number
  }
}

type Thread = {
  id: string
  title: string
  updatedAt: number
  messages: Message[]
  projectId?: string
}

type Attachment = { dataUrl: string; name: string }
type Project = {
  id: string
  name: string
  createdAt: number
}
type ThinkingEffort = 'off' | 'medium' | 'high'
type Tone = 'Balanced' | 'Concise' | 'Explanatory' | 'Formal'

const TONES: Tone[] = ['Balanced', 'Concise', 'Explanatory', 'Formal']

const STARTER_PROMPTS = [
  {
    label: 'Math & Plot',
    prompt:
      'Explain damped harmonic motion with key LaTeX equations and a ```chart comparing underdamped vs critically damped curves.',
  },
  {
    label: 'Architecture Diagram',
    prompt:
      'Design a real-time collaborative notes architecture and draw a clear diagram using create_diagram.',
  },
  {
    label: 'Live Web Research',
    prompt: 'Search the web for the latest major breakthroughs in open-weight AI models and summarize key benchmarks.',
  },
  {
    label: 'Interactive Widget',
    prompt:
      'Build an interactive compound interest & savings visualizer inside an ```artifact-html block.',
  },
] as const

const MODELS = [
  {
    label: 'Nemotron 3.5 Lightning',
    value: 'nemotron-3.5-lightning',
    hint: 'Ultra-fast 30B MoE · Default',
  },
  { label: 'Mistral Large 4', value: 'mistral-large-4', hint: 'Frontier 1T · Vision & Tools' },
  {
    label: 'Nemotron 3.5 Super VL',
    value: 'nemotron-3.5-super-vl',
    hint: '120B Vision & Reasoning',
  },
  { label: 'Kimi K3.1 Pro', value: 'kimi-k3.1-pro', hint: 'Deep Reasoning & Coding' },
  {
    label: 'Nemotron 3 Nano Omni',
    value: 'nemotron-3-nano-omni',
    hint: 'Fast Voice, Image & Reasoning',
  },
] as const
const STORAGE_KEY = 'julius-threads-v1'
const PREFERENCES_KEY = 'julius-preferences-v1'
const PROJECTS_KEY = 'julius-projects-v1'
const RECENT_IMAGES_KEY = 'julius-recent-images-v1'

function uid() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`
}

function encodeShare(thread: Thread) {
  let remainingCharacters = 10000
  const messages = thread.messages
    .slice(-20)
    .reverse()
    .map(({ role, text, imageName }) => {
      const sharedText = text.slice(0, Math.max(0, remainingCharacters))
      remainingCharacters -= sharedText.length
      return { role, text: sharedText, imageName }
    })
    .filter((message) => message.text || message.imageName)
    .reverse()
  const snapshot = {
    version: 1,
    title: thread.title.slice(0, 80),
    messages,
  }
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot))
  let binary = ''
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte)
  })
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decodeShare(value: string): { title: string; messages: Message[] } | null {
  try {
    const padded = value
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(value.length / 4) * 4, '=')
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      version?: number
      title?: unknown
      messages?: unknown
    }
    if (
      parsed.version !== 1 ||
      typeof parsed.title !== 'string' ||
      !Array.isArray(parsed.messages)
    ) {
      return null
    }
    const messages = parsed.messages
      .slice(0, 40)
      .filter(
        (message): message is { role: 'user' | 'assistant'; text: string; imageName?: string } =>
          typeof message === 'object' &&
          message !== null &&
          'role' in message &&
          (message.role === 'user' || message.role === 'assistant') &&
          'text' in message &&
          typeof message.text === 'string' &&
          message.text.length <= 12000,
      )
      .map((message) => ({
        id: uid(),
        role: message.role,
        text: message.text,
        imageName:
          typeof message.imageName === 'string' ? message.imageName.slice(0, 160) : undefined,
      }))
    if (!messages.length) return null
    return { title: parsed.title.slice(0, 80) || 'Shared chat', messages }
  } catch {
    return null
  }
}

function useClickAway(cb: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) cb()
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [cb])
  return ref
}

function ModelSelector({
  model,
  effort,
  tone,
  directModelLabel,
  onModelChange,
  onEffortChange,
  onToneChange,
}: {
  model: string
  effort: ThinkingEffort
  tone: Tone
  directModelLabel?: string
  onModelChange: (model: string) => void
  onEffortChange: (effort: ThinkingEffort) => void
  onToneChange: (tone: Tone) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useClickAway(() => setOpen(false))
  const modelLabel =
    directModelLabel || (MODELS.find((item) => item.value === model)?.label ?? MODELS[0].label)

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label="Choose model, tone, and thinking effort"
        className="flex items-center gap-2 rounded-full border border-white/10 bg-white/4 px-3 py-1.5 text-xs font-bold text-alabaster transition hover:bg-graphite"
      >
        <span className="max-w-44 truncate">{modelLabel}</span>
        <I.ChevronDown size={13} />
      </button>
      {open && (
        <div className="rise absolute left-0 top-full z-40 mt-2 w-72 rounded-xl border border-white/10 bg-slate p-2 shadow-2xl">
          <p className="px-2 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-titanium">
            {directModelLabel ? 'NVIDIA Server Models (Direct mode active)' : 'Model'}
          </p>
          {MODELS.map((item) => (
            <button
              type="button"
              key={item.value}
              onClick={() => onModelChange(item.value)}
              className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm text-alabaster transition hover:bg-graphite"
            >
              <span>
                <span className="block font-bold">{item.label}</span>
                <span className="mt-0.5 block text-xs font-normal text-titanium">
                  {item.hint}
                </span>
              </span>
              {!directModelLabel && item.value === model && (
                <I.CheckIcon size={15} className="text-gold" />
              )}
            </button>
          ))}
          <div className="my-2 border-t border-white/8" />
          <div className="px-2">
            <p className="text-xs font-bold text-alabaster">Thinking effort</p>
            <p className="mt-0.5 text-[11px] text-titanium">Applied to the next response</p>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {(['off', 'medium', 'high'] as const).map((option) => (
              <button
                type="button"
                key={option}
                onClick={() => onEffortChange(option)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold capitalize transition ${
                  effort === option
                    ? 'border-gold/60 bg-gold/10 text-alabaster'
                    : 'border-white/8 text-titanium hover:bg-graphite hover:text-alabaster'
                }`}
              >
                {option === 'off' ? 'Off' : option}
              </button>
            ))}
          </div>
          <div className="my-2 border-t border-white/8" />
          <div className="px-2">
            <p className="text-xs font-bold text-alabaster">Response tone</p>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {TONES.map((option) => (
              <button
                type="button"
                key={option}
                onClick={() => onToneChange(option)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                  tone === option
                    ? 'border-gold/60 bg-gold/10 text-alabaster'
                    : 'border-white/8 text-titanium hover:bg-graphite hover:text-alabaster'
                }`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function AttachmentPreview({
  attachment,
  onRemove,
}: {
  attachment: Attachment
  onRemove: () => void
}) {
  return (
    <div className="mb-3 flex w-fit max-w-full items-center gap-2 rounded-xl border border-white/10 bg-obsidian p-1.5 pr-2 text-xs text-titanium">
      <div className="relative size-12 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-graphite">
        <Image
          src={attachment.dataUrl}
          alt={`Preview of ${attachment.name}`}
          fill
          unoptimized
          sizes="48px"
          className="object-cover"
        />
      </div>
      <span className="max-w-44 truncate">{attachment.name}</span>
      <button
        type="button"
        onClick={onRemove}
        aria-label="Remove attachment"
        className="rounded-md p-1 text-titanium transition hover:bg-white/5 hover:text-alabaster"
      >
        <I.CloseIcon size={14} />
      </button>
    </div>
  )
}

function ThreadMenu({
  thread,
  projects,
  active,
  onOpen,
  onRename,
  onShare,
  onExport,
  onAssign,
  onDelete,
}: {
  thread: Thread
  projects: Project[]
  active: boolean
  onOpen: () => void
  onRename: () => void
  onShare: () => void
  onExport: () => void
  onAssign: (projectId?: string) => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const [showProjects, setShowProjects] = useState(false)
  const ref = useClickAway(() => {
    setOpen(false)
    setShowProjects(false)
  })
  const project = projects.find((item) => item.id === thread.projectId)

  return (
    <div
      ref={ref}
      className={`group relative flex items-center rounded-lg transition hover:bg-white/5 ${
        open ? 'z-20 bg-white/5' : active ? 'bg-white/5' : ''
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 truncate px-3 py-2 text-left text-sm text-titanium transition group-hover:text-alabaster"
      >
        <span className="block truncate">{thread.title}</span>
        {project && (
          <span className="mt-0.5 block truncate text-[10px] text-gold">{project.name}</span>
        )}
      </button>
      <button
        type="button"
        onClick={() => {
          setOpen(!open)
          setShowProjects(false)
        }}
        aria-label={`Actions for ${thread.title}`}
        aria-expanded={open}
        className="mr-1 grid size-7 shrink-0 place-items-center rounded-md text-titanium opacity-0 transition hover:bg-white/8 hover:text-alabaster group-hover:opacity-100 focus:opacity-100"
      >
        <I.MoreIcon size={17} />
      </button>
      {open && (
        <div className="rise absolute right-1 top-9 z-40 w-52 rounded-xl border border-white/10 bg-slate p-1.5 shadow-2xl">
          {showProjects ? (
            <>
              <button
                type="button"
                onClick={() => setShowProjects(false)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-bold text-titanium hover:bg-graphite hover:text-alabaster"
              >
                <I.ChevronRight size={14} className="rotate-180" /> Choose a project
              </button>
              {thread.projectId && (
                <button
                  type="button"
                  onClick={() => {
                    onAssign(undefined)
                    setOpen(false)
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-sm text-alabaster hover:bg-graphite"
                >
                  No project
                </button>
              )}
              {projects.length ? (
                projects.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => {
                      onAssign(item.id)
                      setOpen(false)
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm text-alabaster hover:bg-graphite"
                  >
                    <span className="truncate">{item.name}</span>
                    {thread.projectId === item.id && (
                      <I.CheckIcon size={14} className="text-gold" />
                    )}
                  </button>
                ))
              ) : (
                <p className="px-3 py-2 text-xs leading-5 text-titanium">
                  Create a project from the Projects tab first.
                </p>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  onRename()
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-alabaster hover:bg-graphite"
              >
                <I.EditIcon size={15} /> Rename
              </button>
              <button
                type="button"
                onClick={() => setShowProjects(true)}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-alabaster hover:bg-graphite"
              >
                <I.FolderPlusIcon size={15} /> Add to project
                <I.ChevronRight size={14} className="ml-auto" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onShare()
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-alabaster hover:bg-graphite"
              >
                <I.LinkIcon size={15} /> Share chat
              </button>
              <button
                type="button"
                onClick={() => {
                  onExport()
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-alabaster hover:bg-graphite"
              >
                <I.DownloadIcon size={15} /> Export Markdown
              </button>
              <div className="my-1 border-t border-white/8" />
              <button
                type="button"
                onClick={() => {
                  onDelete()
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[#d98a8a] hover:bg-crimson/20"
              >
                <I.TrashIcon size={15} /> Delete
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function compressImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read image.'))
    reader.onload = () => {
      const rawUrl = String(reader.result)
      const img = new window.Image()
      img.onerror = () => resolve(rawUrl)
      img.onload = () => {
        const maxSide = 1400
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) return resolve(rawUrl)
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/jpeg', 0.85))
      }
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  })
}

function Composer({
  busy,
  onSend,
  onStop,
}: {
  busy: boolean
  onSend: (text: string, attachment?: Attachment) => void
  onStop: () => void
}) {
  const [text, setText] = useState('')
  const [attachment, setAttachment] = useState<Attachment>()
  const [error, setError] = useState('')
  const [listening, setListening] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [recentImages, setRecentImages] = useState<Attachment[]>([])
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const nativeCameraInput = useRef<HTMLInputElement>(null)
  const attachMenuRef = useClickAway(() => setAttachOpen(false))
  const recognitionRef = useRef<{ stop: () => void } | null>(null)

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_IMAGES_KEY) ?? '[]') as Attachment[]
      if (Array.isArray(saved)) setRecentImages(saved.slice(0, 5))
    } catch {
      // Ignore invalid local cache
    }
  }, [])

  const attachPhoto = (next: Attachment) => {
    setAttachment(next)
    setError('')
    setAttachOpen(false)
    setRecentImages((prev) => {
      const updated = [next, ...prev.filter((item) => item.dataUrl !== next.dataUrl)].slice(0, 5)
      try {
        localStorage.setItem(RECENT_IMAGES_KEY, JSON.stringify(updated))
      } catch {
        // Ignore storage quota overflow on large images
      }
      return updated
    })
  }

  const toggleVoice = () => {
    if (listening) {
      recognitionRef.current?.stop()
      setListening(false)
      return
    }
    const SpeechRec =
      (window as unknown as {
        SpeechRecognition?: new () => {
          lang: string
          interimResults: boolean
          onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void
          onerror: () => void
          onend: () => void
          start: () => void
          stop: () => void
        }
        webkitSpeechRecognition?: new () => {
          lang: string
          interimResults: boolean
          onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void
          onerror: () => void
          onend: () => void
          start: () => void
          stop: () => void
        }
      }).SpeechRecognition ||
      (window as unknown as {
        webkitSpeechRecognition?: new () => {
          lang: string
          interimResults: boolean
          onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void
          onerror: () => void
          onend: () => void
          start: () => void
          stop: () => void
        }
      }).webkitSpeechRecognition
    if (!SpeechRec) {
      setError('Voice dictation is not supported in this browser.')
      return
    }
    setError('')
    const rec = new SpeechRec()
    rec.lang = 'en-US'
    rec.interimResults = false
    rec.onresult = (e) => {
      const spoken = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? '')
        .join(' ')
        .trim()
      if (spoken) {
        setText((prev) => (prev ? `${prev.trim()} ${spoken}` : spoken))
      }
    }
    rec.onerror = () => setListening(false)
    rec.onend = () => setListening(false)
    recognitionRef.current = rec
    setListening(true)
    rec.start()
  }

  useEffect(() => {
    if (!textarea.current) return
    textarea.current.style.height = 'auto'
    textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 180)}px`
  }, [text])

  const processImageFile = (file: File) => {
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > 15 * 1024 * 1024
    ) {
      setError('Choose a PNG, JPEG, or WebP under 15 MB.')
      return
    }
    void compressImageFile(file)
      .then((dataUrl) => attachPhoto({ dataUrl, name: file.name || `image-${Date.now()}.png` }))
      .catch(() => setError('Could not process image.'))
  }

  const selectImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    processImageFile(file)
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items
    if (!items) return
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) {
          event.preventDefault()
          processImageFile(file)
          return
        }
      }
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer?.files?.[0]
    if (file && file.type.startsWith('image/')) {
      processImageFile(file)
    }
  }

  const submit = () => {
    if ((!text.trim() && !attachment) || busy) return
    onSend(text.trim() || 'Describe this image.', attachment)
    setText('')
    setAttachment(undefined)
  }

  return (
    <div>
      <div
        onClick={(e) => {
          if (e.target === e.currentTarget) textarea.current?.focus()
        }}
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`cursor-text rounded-2xl border bg-slate p-3 shadow-[0_14px_40px_rgba(0,0,0,.18)] transition focus-within:border-gold ${
          dragging ? 'border-gold ring-2 ring-gold/30' : 'border-graphite/80'
        }`}
      >
        {attachment && (
          <AttachmentPreview attachment={attachment} onRemove={() => setAttachment(undefined)} />
        )}
        <textarea
          ref={textarea}
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
          placeholder="Message Julius (paste or drop images anytime)"
          className="block max-h-[180px] w-full resize-none bg-transparent px-2 py-1.5 text-[15px] leading-6 text-alabaster caret-gold outline-none placeholder:text-titanium"
        />
        <div className="mt-2 flex items-center justify-between">
          <div ref={attachMenuRef} className="relative flex items-center gap-1">
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={selectImage}
              className="hidden"
            />
            <input
              ref={nativeCameraInput}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={selectImage}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => setAttachOpen((v) => !v)}
              aria-label="Attach image or camera"
              aria-expanded={attachOpen}
              className={`rounded-lg p-2 transition ${
                attachOpen
                  ? 'bg-gold text-[#18181b]'
                  : 'text-titanium hover:bg-white/5 hover:text-alabaster'
              }`}
            >
              <I.PaperclipIcon size={18} />
            </button>
            {attachOpen && (
              <div className="rise absolute bottom-full left-0 z-40 mb-2 w-72 rounded-2xl border border-graphite/80 bg-slate p-3 shadow-2xl">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAttachOpen(false)
                      setCameraOpen(true)
                    }}
                    className="flex items-center justify-center gap-2 rounded-xl bg-gold px-3 py-2.5 text-xs font-bold text-[#18181b] transition hover:brightness-105"
                  >
                    <I.CameraIcon size={15} />
                    <span>Camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAttachOpen(false)
                      fileInput.current?.click()
                    }}
                    className="flex items-center justify-center gap-2 rounded-xl border border-graphite/70 bg-void px-3 py-2.5 text-xs font-medium text-alabaster transition hover:bg-graphite"
                  >
                    <I.ImageIcon size={15} />
                    <span>Upload</span>
                  </button>
                </div>
                <div className="mt-3 border-t border-graphite/60 pt-2.5">
                  <div className="mb-2 flex items-center justify-between text-[11px] text-titanium">
                    <span>Recent photos</span>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachOpen(false)
                        fileInput.current?.click()
                      }}
                      className="font-medium text-alabaster hover:underline"
                    >
                      See more
                    </button>
                  </div>
                  {recentImages.length > 0 ? (
                    <div className="grid grid-cols-5 gap-1.5">
                      {recentImages.map((item, idx) => (
                        <button
                          key={`${item.name}-${idx}`}
                          type="button"
                          onClick={() => attachPhoto(item)}
                          title={item.name}
                          className="aspect-square overflow-hidden rounded-lg border border-graphite/70 bg-void transition hover:border-gold"
                        >
                          <img
                            src={item.dataUrl}
                            alt={item.name}
                            className="h-full w-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setAttachOpen(false)
                        fileInput.current?.click()
                      }}
                      className="w-full rounded-xl border border-dashed border-graphite/80 py-3 text-center text-xs text-titanium hover:border-gold hover:text-alabaster"
                    >
                      Tap to choose from gallery
                    </button>
                  )}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={toggleVoice}
              aria-label={listening ? 'Stop voice input' : 'Voice input'}
              className={`rounded-lg p-2 transition ${
                listening
                  ? 'bg-gold text-[#18181b]'
                  : 'text-titanium hover:bg-white/5 hover:text-alabaster'
              }`}
            >
              <I.MicIcon size={18} />
            </button>
          </div>
          <button
            type="button"
            onClick={busy ? onStop : submit}
            disabled={!busy && !text.trim() && !attachment}
            aria-label={busy ? 'Stop generating' : 'Send message'}
            className="grid size-9 place-items-center rounded-lg bg-gold text-[#18181b] shadow-glow transition hover:brightness-110 disabled:opacity-40 disabled:shadow-none"
          >
            {busy ? <I.StopIcon size={17} /> : <I.ArrowUp size={18} />}
          </button>
        </div>
      </div>
      {error && <p className="mt-2 px-2 text-xs text-[#e3a9a9]">{error}</p>}
      {cameraOpen && (
        <CameraModal
          onCapture={(dataUrl, name) => {
            setCameraOpen(false)
            attachPhoto({ dataUrl, name })
          }}
          onNativeFallback={() => nativeCameraInput.current?.click()}
          onClose={() => setCameraOpen(false)}
        />
      )}
    </div>
  )
}

function ActivityPreview({
  thinkingText,
  searches,
  durationMs,
  active,
  open,
  onToggle,
}: {
  thinkingText?: string
  searches?: SearchAction[]
  durationMs?: number
  active?: boolean
  open?: boolean
  onToggle?: () => void
}) {
  const [internalOpen, setInternalOpen] = useState(false)
  const expanded = open ?? internalOpen
  const toggle = onToggle ?? (() => setInternalOpen((current) => !current))

  const hasSearches = Boolean(searches && searches.length > 0)
  const hasThinking = Boolean(thinkingText && thinkingText.trim().length > 0)
  if (!active && !hasSearches && !hasThinking) return null

  const isSearching = Boolean(active && searches?.some((item) => item.status === 'searching'))
  const seconds = durationMs ? Math.max(1, Math.round(durationMs / 1000)) : null

  const summaryLabel = active
    ? isSearching
      ? 'Searching the web…'
      : 'Thinking…'
    : hasSearches && hasThinking
      ? `Thought & searched${seconds ? ` (${seconds}s)` : ''}`
      : hasSearches
        ? `Searched the web${seconds ? ` (${seconds}s)` : ''}`
        : `Thought${seconds ? ` for ${seconds}s` : ''}`

  return (
    <div className="rise max-w-xl">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="inline-flex items-center gap-1.5 py-0.5 text-left text-[13px] text-titanium transition hover:text-alabaster"
      >
        <span>{summaryLabel}</span>
        <I.ChevronDown
          size={14}
          className={`shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
        />
      </button>
      {expanded && (
        <div className="mt-2 space-y-2.5 border-l border-titanium/25 pl-3 text-xs leading-relaxed text-titanium">
          {hasSearches && (
            <div className="space-y-2">
              {searches!.map((search, idx) => (
                <div key={`${search.query}-${idx}`} className="space-y-1">
                  <div className="text-titanium/90">
                    {search.status === 'searching'
                      ? `Searching: "${search.query}"…`
                      : `Searched: "${search.query}"`}
                  </div>
                  {search.results.length > 0 && (
                    <ul className="space-y-1 pl-2">
                      {search.results.slice(0, 5).map((hit, hitIdx) => (
                        <li key={`${hit.url}-${hitIdx}`} className="truncate">
                          <a
                            href={hit.url}
                            target="_blank"
                            rel="noreferrer"
                            className="underline decoration-titanium/40 underline-offset-2 hover:text-alabaster"
                          >
                            {hit.title}
                          </a>
                          {hit.source ? (
                            <span className="ml-1.5 text-[11px] text-titanium/60">
                              · {hit.source}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
          {hasThinking && <div className="whitespace-pre-wrap">{thinkingText!.trim()}</div>}
          {active && !hasSearches && !hasThinking && (
            <div className="text-titanium/70">Waiting for model output…</div>
          )}
        </div>
      )}
    </div>
  )
}

function PdfCardsStrip({ pdfs }: { pdfs?: PdfAttachment[] }) {
  if (!pdfs || pdfs.length === 0) return null
  return (
    <div className="mb-3 space-y-2">
      {pdfs.map((pdf) => (
        <div
          key={pdf.url}
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-graphite/70 bg-slate px-4 py-3"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-gold/20 text-alabaster">
              <I.FileIcon size={18} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-alabaster">{pdf.title}</p>
              <p className="truncate text-xs text-titanium">
                {pdf.filename} · {pdf.pageCount} {pdf.pageCount === 1 ? 'page' : 'pages'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={pdf.url}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-graphite/70 bg-void px-3 py-1.5 text-xs font-medium text-alabaster transition hover:bg-graphite"
            >
              Open PDF
            </a>
            <a
              href={pdf.url.includes('/api/files/') ? `${pdf.url}?download=1` : pdf.url}
              download={pdf.filename}
              className="rounded-lg bg-gold px-3 py-1.5 text-xs font-bold text-[#18181b] transition hover:brightness-105"
            >
              Download
            </a>
          </div>
        </div>
      ))}
    </div>
  )
}

function ResearchImagesStrip({ searches }: { searches?: SearchAction[] }) {
  if (!searches || searches.length === 0) return null
  const images = searches
    .filter((s) => s.tool !== 'generate_image')
    .flatMap((s) => s.results)
    .filter((hit): hit is SearchHit & { imageUrl: string } => Boolean(hit.imageUrl))
    .filter((hit, idx, arr) => arr.findIndex((x) => x.imageUrl === hit.imageUrl) === idx)
    .slice(0, 4)
  if (images.length === 0) return null

  return (
    <div className="mb-3 flex gap-2.5 overflow-x-auto pb-1">
      {images.map((item) => (
        <a
          key={item.imageUrl}
          href={item.url}
          target="_blank"
          rel="noreferrer"
          className="group relative h-24 w-36 shrink-0 overflow-hidden rounded-xl border border-graphite/70 bg-slate"
        >
          <img
            src={item.imageUrl}
            alt={item.title}
            loading="lazy"
            onError={(e) => {
              const parent = e.currentTarget.parentElement
              if (parent) parent.style.display = 'none'
            }}
            className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
          />
          <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-2 py-1 text-[10px] text-white">
            {item.title}
          </span>
        </a>
      ))}
    </div>
  )
}

function UserBubble({
  message,
  disabled,
  onSaveEdit,
}: {
  message: Message
  disabled: boolean
  onSaveEdit: (nextText: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.text)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearHold = () => {
    if (holdTimer.current) {
      clearTimeout(holdTimer.current)
      holdTimer.current = null
    }
  }

  return (
    <div
      className="group rise flex flex-col items-end"
      onTouchStart={() => {
        clearHold()
        holdTimer.current = setTimeout(() => setMenuOpen((v) => !v), 420)
      }}
      onTouchMove={clearHold}
      onTouchEnd={clearHold}
    >
      <div className="max-w-[85%] rounded-2xl bg-slate px-4 py-3 text-[15px] leading-6 text-alabaster ring-1 ring-white/8">
        {message.imageDataUrl ? (
          <div className="relative mb-3 size-24 overflow-hidden rounded-xl border border-white/10 bg-graphite">
            <Image
              src={message.imageDataUrl}
              alt={
                message.imageName ? `Attached image: ${message.imageName}` : 'Attached image'
              }
              fill
              unoptimized
              sizes="96px"
              className="object-cover"
            />
          </div>
        ) : (
          message.imageName && (
            <div className="mb-2 flex items-center gap-2 text-xs text-gold">
              <I.PaperclipIcon size={13} />
              {message.imageName}
            </div>
          )
        )}
        {editing ? (
          <div className="min-w-[220px] space-y-2 sm:min-w-[320px]">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={3}
              autoFocus
              className="w-full resize-y rounded-lg border border-graphite bg-obsidian px-2.5 py-2 text-sm text-alabaster caret-gold outline-none focus:border-gold"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDraft(message.text)
                  setEditing(false)
                }}
                className="rounded-lg border border-graphite px-2.5 py-1 text-xs text-titanium hover:text-alabaster"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={disabled || !draft.trim()}
                onClick={() => {
                  setEditing(false)
                  setMenuOpen(false)
                  onSaveEdit(draft.trim())
                }}
                className="rounded-lg bg-gold px-3 py-1 text-xs font-bold text-[#18181b] disabled:opacity-40"
              >
                Save &amp; Send
              </button>
            </div>
          </div>
        ) : (
          <div className="whitespace-pre-wrap">{message.text}</div>
        )}
      </div>
      {!editing && (
        <div
          className={`mt-1 flex items-center gap-1 transition-opacity ${
            menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              void copyToClipboard(message.text)
              setCopied(true)
              setTimeout(() => {
                setCopied(false)
                setMenuOpen(false)
              }, 1200)
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-titanium hover:bg-white/5 hover:text-alabaster"
          >
            {copied ? <I.CheckIcon size={12} className="text-gold" /> : <I.CopyIcon size={12} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setDraft(message.text)
              setEditing(true)
              setMenuOpen(false)
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-titanium hover:bg-white/5 hover:text-alabaster disabled:opacity-40"
          >
            <I.EditIcon size={12} />
            <span>Edit</span>
          </button>
        </div>
      )}
    </div>
  )
}

function MessageText({ text }: { text: string }) {
  return <RichMessage text={text} />
}

function Actions({ text, onRegenerate }: { text: string; onRegenerate?: () => void }) {
  const [copied, setCopied] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [vote, setVote] = useState<'up' | 'down' | null>(null)
  const buttonClass =
    'rounded-lg p-1.5 text-titanium transition hover:bg-white/5 hover:text-alabaster'

  const toggleSpeak = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    if (speaking) {
      window.speechSynthesis.cancel()
      setSpeaking(false)
      return
    }
    window.speechSynthesis.cancel()
    const clean = text.replace(/```[\s\S]*?```/g, ' ').replace(/[#*`$_]/g, '')
    const utterance = new SpeechSynthesisUtterance(clean)
    const voices = window.speechSynthesis.getVoices()
    const femaleVoice =
      voices.find((v) =>
        /samantha|victoria|karen|aria|jenny|zira|ava|allison|serena|moira|tessa|female|woman|google us english/i.test(
          v.name,
        ),
      ) ?? voices.find((v) => v.lang.startsWith('en'))
    if (femaleVoice) utterance.voice = femaleVoice
    utterance.pitch = 1.05
    utterance.rate = 1.0
    utterance.onend = () => setSpeaking(false)
    utterance.onerror = () => setSpeaking(false)
    setSpeaking(true)
    window.speechSynthesis.speak(utterance)
  }

  return (
    <div className="mt-3 flex items-center gap-0.5">
      <button
        type="button"
        aria-label="Copy response"
        className={buttonClass}
        onClick={() => {
          void copyToClipboard(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1400)
        }}
      >
        {copied ? <I.CheckIcon size={16} className="text-gold" /> : <I.CopyIcon size={16} />}
      </button>
      <button
        type="button"
        aria-label={speaking ? 'Stop reading aloud' : 'Read aloud'}
        className={`${buttonClass} ${speaking ? '!text-gold' : ''}`}
        onClick={toggleSpeak}
      >
        <I.VolumeIcon size={16} />
      </button>
      {onRegenerate && (
        <button
          type="button"
          aria-label="Regenerate response"
          className={buttonClass}
          onClick={onRegenerate}
        >
          <I.RefreshIcon size={16} />
        </button>
      )}
      <button
        type="button"
        aria-label="Good response"
        className={`${buttonClass} ${vote === 'up' ? '!text-gold' : ''}`}
        onClick={() => setVote(vote === 'up' ? null : 'up')}
      >
        <I.ThumbUp size={16} />
      </button>
      <button
        type="button"
        aria-label="Bad response"
        className={`${buttonClass} ${vote === 'down' ? '!text-[#d98a8a]' : ''}`}
        onClick={() => setVote(vote === 'down' ? null : 'down')}
      >
        <I.ThumbDown size={16} />
      </button>
    </div>
  )
}

function Modal({
  title,
  children,
  onClose,
  wide = false,
  large = false,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  large?: boolean
}) {
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <button
        type="button"
        className="absolute inset-0 cursor-default"
        onClick={onClose}
        aria-label="Close dialog"
      />
      <div
        className={`rise relative w-full rounded-2xl border border-white/10 bg-slate p-5 shadow-2xl ${
          large ? 'max-w-5xl' : wide ? 'max-w-2xl' : 'max-w-md'
        }`}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-alabaster">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-titanium hover:bg-white/5 hover:text-alabaster"
          >
            <I.CloseIcon size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function ChatApp() {
  const [messages, setMessages] = useState<Message[]>([])
  const [threads, setThreads] = useState<Thread[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [currentThread, setCurrentThread] = useState<string | null>(null)
  const [model, setModel] = useState<string>(MODELS[0].value)
  const [tone, setTone] = useState<Tone>('Balanced')
  const [customInstructions, setCustomInstructions] = useState('')
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort>('off')
  const [liveThinking, setLiveThinking] = useState('')
  const [liveSearches, setLiveSearches] = useState<SearchAction[]>([])
  const [livePdfs, setLivePdfs] = useState<PdfAttachment[]>([])
  const [activityOpen, setActivityOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [collapsed, setCollapsed] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [modal, setModal] = useState<'projects' | 'settings' | 'share' | 'rename' | null>(null)
  const [settingsSection, setSettingsSection] = useState<
    'profile' | 'connection' | 'appearance' | 'data'
  >('profile')
  const [connection, setConnection] = useState<ConnectionConfig>(DEFAULT_CONNECTION)
  const [connectionTest, setConnectionTest] = useState<{
    status: 'idle' | 'testing' | 'ok' | 'error'
    message: string
  }>({ status: 'idle', message: '' })
  const [selectedProject, setSelectedProject] = useState<string | null>(null)
  const [newProjectName, setNewProjectName] = useState('')
  const [showNewProject, setShowNewProject] = useState(false)
  const [targetThread, setTargetThread] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [shareUrl, setShareUrl] = useState('')
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')
  const [profileName, setProfileName] = useState('Julius user')
  const [toast, setToast] = useState('')
  const [hydrated, setHydrated] = useState(false)
  const scrollArea = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const stickToBottom = useRef(true)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const aborter = useRef<AbortController | null>(null)

  const notify = (msg: string, ms = 1800) => {
    setToast(msg)
    setTimeout(() => setToast(''), ms)
  }

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as Thread[]
      const storedProjects = JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? '[]') as Project[]
      const validThreads = Array.isArray(stored) ? stored : []
      if (Array.isArray(storedProjects)) setProjects(storedProjects)
      const preferences = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '{}') as {
        profileName?: string
        theme?: 'dark' | 'light'
        thinkingEffort?: ThinkingEffort
        model?: string
        tone?: Tone
        customInstructions?: string
      }
      if (preferences.profileName?.trim()) setProfileName(preferences.profileName.trim())
      if (preferences.theme === 'dark' || preferences.theme === 'light') setTheme(preferences.theme)
      if (
        preferences.thinkingEffort === 'off' ||
        preferences.thinkingEffort === 'medium' ||
        preferences.thinkingEffort === 'high'
      ) {
        setThinkingEffort(preferences.thinkingEffort)
      }
      if (preferences.model && MODELS.some((item) => item.value === preferences.model)) {
        setModel(preferences.model)
      }
      if (preferences.tone && TONES.includes(preferences.tone)) {
        setTone(preferences.tone)
      }
      if (typeof preferences.customInstructions === 'string') {
        setCustomInstructions(preferences.customInstructions)
      }

      let nextConnection = { ...DEFAULT_CONNECTION }
      try {
        const storedConn = JSON.parse(
          localStorage.getItem(CONNECTION_KEY) ?? '{}',
        ) as Partial<ConnectionConfig>
        if (storedConn && typeof storedConn === 'object') {
          nextConnection = {
            mode:
              storedConn.mode === 'backend' || storedConn.mode === 'openai'
                ? storedConn.mode
                : 'auto',
            backendUrl: typeof storedConn.backendUrl === 'string' ? storedConn.backendUrl : '',
            apiBaseUrl:
              typeof storedConn.apiBaseUrl === 'string' && storedConn.apiBaseUrl
                ? storedConn.apiBaseUrl
                : DEFAULT_CONNECTION.apiBaseUrl,
            apiKey: typeof storedConn.apiKey === 'string' ? storedConn.apiKey : '',
            directModel:
              typeof storedConn.directModel === 'string' && storedConn.directModel
                ? storedConn.directModel
                : DEFAULT_CONNECTION.directModel,
          }
        }
      } catch {
        // Ignore invalid connection cache
      }

      const params = new URLSearchParams(window.location.search)
      const backendParam = params.get('backend')
      if (backendParam) {
        const normalized = normalizeBaseUrl(backendParam)
        if (normalized) {
          nextConnection = { ...nextConnection, mode: 'backend', backendUrl: normalized }
          params.delete('backend')
          const qs = params.toString()
          window.history.replaceState(
            null,
            '',
            `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`,
          )
          notify('Connected to Julius backend', 2200)
        }
      }
      setConnection(nextConnection)

      const shareValue = window.location.hash.startsWith('#share=')
        ? window.location.hash.slice('#share='.length)
        : ''
      const shared = shareValue ? decodeShare(shareValue) : null
      if (shared) {
        const sharedId = `shared-${shareValue.length}-${shareValue.slice(-12)}`
        const existing = validThreads.find((thread) => thread.id === sharedId)
        const sharedThread: Thread = existing ?? {
          id: sharedId,
          title: shared.title,
          messages: shared.messages,
          updatedAt: Date.now(),
        }
        setThreads(
          existing
            ? validThreads
            : [sharedThread, ...validThreads].sort((a, b) => b.updatedAt - a.updatedAt),
        )
        setCurrentThread(sharedId)
        setMessages(sharedThread.messages)
        setToast(existing ? 'Shared chat opened' : 'Shared chat added to your workspace')
        setTimeout(() => setToast(''), 2200)
      } else {
        setThreads(validThreads)
      }
    } catch {
      localStorage.removeItem(STORAGE_KEY)
    }
    setCollapsed(window.matchMedia('(max-width: 1023px)').matches)
    setHydrated(true)
  }, [])

  useEffect(() => {
    if (!hydrated) return
    try {
      const lightweightThreads = threads.slice(0, 20).map((thread) => ({
        ...thread,
        messages: thread.messages.map(({ imageDataUrl: _imageDataUrl, ...message }) => message),
      }))
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lightweightThreads))
    } catch {
      // The current conversation still works if browser storage is unavailable.
    }
  }, [threads, hydrated])

  useEffect(() => {
    if (!hydrated) return
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects))
  }, [projects, hydrated])

  useEffect(() => {
    if (!hydrated) return
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ profileName, theme, thinkingEffort, model, tone, customInstructions }),
    )
  }, [profileName, theme, thinkingEffort, model, tone, customInstructions, hydrated])

  useEffect(() => {
    if (!hydrated) return
    localStorage.setItem(CONNECTION_KEY, JSON.stringify(connection))
  }, [connection, hydrated])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && modal) {
        setModal(null)
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCollapsed(false)
        setTimeout(() => searchInputRef.current?.focus(), 60)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modal])

  const handleScroll = () => {
    const el = scrollArea.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 96
    stickToBottom.current = nearBottom
    setShowScrollBottom(!nearBottom)
  }

  useEffect(() => {
    if (!stickToBottom.current) return
    const el = scrollArea.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, busy])

  const syncThread = (threadId: string, nextMessages: Message[]) => {
    setThreads((current) =>
      current
        .map((thread) =>
          thread.id === threadId
            ? { ...thread, messages: nextMessages, updatedAt: Date.now() }
            : thread,
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    )
  }

  const getResponse = async (baseMessages: Message[], threadId: string) => {
    if (!hasConfiguredAi(connection)) {
      setMessages(baseMessages)
      syncThread(threadId, baseMessages)
      setSettingsSection('connection')
      setModal('settings')
      notify('Connect a Julius backend or API key to send messages', 2600)
      return
    }

    const backendBase = getActiveBackendBase(connection)
    const assistant: Message = { id: uid(), role: 'assistant', text: '' }
    let nextMessages = [...baseMessages, assistant]
    setMessages(nextMessages)
    syncThread(threadId, nextMessages)
    setBusy(true)
    setLiveThinking('')
    setLiveSearches([])
    setLivePdfs([])
    setActivityOpen(false)
    const startedAt = Date.now()
    const controller = new AbortController()
    aborter.current = controller
    let answer = ''
    let thinkingText = ''
    let searches: SearchAction[] = []
    let pdfs: PdfAttachment[] = []
    const memoryContext = threads
      .filter((thread) => thread.id !== threadId && thread.messages.length > 0)
      .slice(0, 8)
      .map((thread) => {
        const snippet = thread.messages
          .slice(-4)
          .map((m) => `${m.role === 'user' ? 'User' : 'Julius'}: ${m.text.slice(0, 220)}`)
          .join(' | ')
        return `- [${thread.title}]: ${snippet}`
      })
      .join('\n')
      .slice(0, 3200)

    const flushLive = () => {
      setMessages([
        ...baseMessages,
        {
          ...assistant,
          text: rewriteMarkdownFileUrls(answer, backendBase),
        },
      ])
    }

    try {
      if (connection.mode === 'openai') {
        await streamDirectOpenAiChat({
          conn: connection,
          messages: baseMessages.map(({ role, text, imageDataUrl }) => ({
            role,
            text,
            imageDataUrl,
          })),
          tone,
          customInstructions,
          memoryContext,
          signal: controller.signal,
          onThinking: (text) => {
            const clean = text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
            if (clean) {
              thinkingText += clean
              setLiveThinking(thinkingText)
            }
          },
          onContent: (text) => {
            answer += text
            flushLive()
          },
          onToolStart: (tool, query) => {
            searches = [...searches, { query, tool, status: 'searching', results: [] }]
            setLiveSearches(searches)
          },
          onToolResult: (tool, query, results) => {
            const idx = searches.findIndex(
              (item) => item.query === query && item.status === 'searching',
            )
            searches =
              idx >= 0
                ? searches.map((item, i) =>
                    i === idx ? { ...item, status: 'done', results } : item,
                  )
                : [...searches, { query, tool, status: 'done', results }]
            setLiveSearches(searches)
          },
          onPdfFile: (pdf) => {
            pdfs = [...pdfs, pdf]
            setLivePdfs(pdfs)
          },
        })
      } else {
        const response = await fetch(`${backendBase}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tone,
            model,
            reasoningEffort: thinkingEffort,
            memoryContext,
            customInstructions,
            messages: baseMessages.map(({ role, text, imageDataUrl }) => ({
              role,
              text,
              imageDataUrl,
            })),
          }),
          signal: controller.signal,
        })
        if (!response.ok || !response.body) {
          const data = (await response.json().catch(() => null)) as { error?: string } | null
          throw new Error(data?.error ?? 'Julius could not answer. Please try again.')
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        const processClientLine = (line: string) => {
          const trimmed = line.trim()
          if (!trimmed) return
          let event: {
            type?: string
            text?: string
            tool?: string
            query?: string
            results?: SearchHit[]
            url?: string
            filename?: string
            title?: string
            pageCount?: number
            error?: string
          }
          try {
            event = JSON.parse(trimmed)
          } catch {
            return
          }
          if (event.type === 'ping') {
            return
          } else if (event.type === 'thinking' && event.text) {
            const clean = event.text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
            if (clean) {
              thinkingText += clean
              setLiveThinking(thinkingText)
            }
          } else if (event.type === 'tool_start' && event.query) {
            searches = [
              ...searches,
              { query: event.query, tool: event.tool, status: 'searching', results: [] },
            ]
            setLiveSearches(searches)
          } else if (event.type === 'tool_result' && event.query) {
            const resolvedResults = (event.results ?? []).map((r) => ({
              ...r,
              url: resolveBackendFileUrl(r.url, backendBase),
              imageUrl: r.imageUrl ? resolveBackendFileUrl(r.imageUrl, backendBase) : undefined,
            }))
            const idx = searches.findIndex(
              (item) => item.query === event.query && item.status === 'searching',
            )
            if (idx >= 0) {
              searches = searches.map((item, i) =>
                i === idx ? { ...item, status: 'done', results: resolvedResults } : item,
              )
            } else {
              searches = [
                ...searches,
                { query: event.query, tool: event.tool, status: 'done', results: resolvedResults },
              ]
            }
            setLiveSearches(searches)
          } else if (event.type === 'pdf_file' && event.url && event.filename) {
            pdfs = [
              ...pdfs,
              {
                url: resolveBackendFileUrl(event.url, backendBase),
                filename: event.filename,
                title: event.title || event.filename,
                pageCount: event.pageCount ?? 1,
              },
            ]
            setLivePdfs(pdfs)
          } else if (event.type === 'content' && event.text) {
            answer += event.text
            flushLive()
          } else if (event.type === 'error' && !answer.trim()) {
            throw new Error(event.error ?? 'The model request failed.')
          }
        }

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) processClientLine(line)
        }
        if (buffer.trim()) processClientLine(buffer)
      }

      if (!answer.trim()) throw new Error('The model returned an empty response. Please retry.')
      const finalAnswer = rewriteMarkdownFileUrls(answer, backendBase)
      const durationMs = Date.now() - startedAt
      const hasActivity = Boolean(thinkingText.trim() || searches.length > 0 || pdfs.length > 0)
      nextMessages = [
        ...baseMessages,
        {
          ...assistant,
          text: finalAnswer,
          activity: hasActivity
            ? {
                thinkingText: thinkingText.trim() || undefined,
                searches: searches.length > 0 ? searches : undefined,
                pdfs: pdfs.length > 0 ? pdfs : undefined,
                durationMs,
              }
            : undefined,
        },
      ]
      setMessages(nextMessages)
      syncThread(threadId, nextMessages)
      if (connection.mode !== 'openai') {
        void fetch(`${backendBase}/api/title`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: nextMessages.map(({ role, text }) => ({ role, text })),
          }),
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((data: { title?: string } | null) => {
            const summary = data?.title?.trim()
            if (!summary) return
            setThreads((current) =>
              current.map((t) => (t.id === threadId ? { ...t, title: summary } : t)),
            )
          })
          .catch(() => {})
      }
    } catch (error) {
      if (controller.signal.aborted) {
        if (!answer) {
          nextMessages = baseMessages
          setMessages(nextMessages)
          syncThread(threadId, nextMessages)
        }
      } else if (answer.trim()) {
        // Keep partial response if stream ended mid-way
        const durationMs = Date.now() - startedAt
        const hasActivity = Boolean(thinkingText.trim() || searches.length > 0 || pdfs.length > 0)
        nextMessages = [
          ...baseMessages,
          {
            ...assistant,
            text: answer,
            activity: hasActivity
              ? {
                  thinkingText: thinkingText.trim() || undefined,
                  searches: searches.length > 0 ? searches : undefined,
                  pdfs: pdfs.length > 0 ? pdfs : undefined,
                  durationMs,
                }
              : undefined,
          },
        ]
        setMessages(nextMessages)
        syncThread(threadId, nextMessages)
      } else {
        const message = error instanceof Error ? error.message : 'Something went wrong.'
        nextMessages = [
          ...baseMessages,
          {
            ...assistant,
            text: `Error: ${message}`,
          },
        ]
        setMessages(nextMessages)
        syncThread(threadId, nextMessages)
      }
    } finally {
      setBusy(false)
      setLiveThinking('')
      setLiveSearches([])
      setLivePdfs([])
      aborter.current = null
    }
  }

  const send = (text: string, attachment?: Attachment) => {
    stickToBottom.current = true
    setShowScrollBottom(false)
    const userMessage: Message = {
      id: uid(),
      role: 'user',
      text,
      imageDataUrl: attachment?.dataUrl,
      imageName: attachment?.name,
    }
    let threadId = currentThread
    if (!threadId) {
      threadId = uid()
      const thread: Thread = {
        id: threadId,
        title: text.slice(0, 46),
        updatedAt: Date.now(),
        messages: [userMessage],
      }
      setThreads((current) => [thread, ...current])
      setCurrentThread(threadId)
    }
    const nextMessages = [...messages, userMessage]
    setMessages(nextMessages)
    syncThread(threadId, nextMessages)
    void getResponse(nextMessages, threadId)
  }

  const newChat = () => {
    aborter.current?.abort()
    setMessages([])
    setCurrentThread(null)
    setBusy(false)
    if (window.location.hash.startsWith('#share=')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    }
    if (window.matchMedia('(max-width: 1023px)').matches) setCollapsed(true)
  }

  const openThread = (thread: Thread) => {
    aborter.current?.abort()
    setCurrentThread(thread.id)
    setMessages(thread.messages)
    setBusy(false)
    if (window.matchMedia('(max-width: 1023px)').matches) setCollapsed(true)
  }

  const deleteThread = (threadId: string) => {
    aborter.current?.abort()
    setThreads((current) => current.filter((thread) => thread.id !== threadId))
    if (currentThread === threadId) {
      setMessages([])
      setCurrentThread(null)
      setBusy(false)
      if (window.location.hash.startsWith('#share=')) {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}`,
        )
      }
    }
    setToast('Chat deleted')
    setTimeout(() => setToast(''), 1800)
  }

  const assignThread = (threadId: string, projectId?: string) => {
    setThreads((current) =>
      current.map((thread) => (thread.id === threadId ? { ...thread, projectId } : thread)),
    )
    const project = projects.find((item) => item.id === projectId)
    setToast(project ? `Added to ${project.name}` : 'Removed from project')
    setTimeout(() => setToast(''), 1800)
  }

  const openRename = (thread: Thread) => {
    setTargetThread(thread.id)
    setRenameValue(thread.title)
    setModal('rename')
  }

  const saveRename = () => {
    const title = renameValue.trim()
    if (!targetThread || !title) return
    setThreads((current) =>
      current.map((thread) => (thread.id === targetThread ? { ...thread, title } : thread)),
    )
    setModal(null)
    setToast('Chat renamed')
    setTimeout(() => setToast(''), 1800)
  }

  const createProject = () => {
    const name = newProjectName.trim()
    if (!name) return
    const project: Project = { id: uid(), name: name.slice(0, 48), createdAt: Date.now() }
    setProjects((current) => [...current, project])
    setSelectedProject(project.id)
    setNewProjectName('')
    setShowNewProject(false)
    setToast('Project created')
    setTimeout(() => setToast(''), 1800)
  }

  const deleteProject = (projectId: string) => {
    setProjects((current) => current.filter((project) => project.id !== projectId))
    setThreads((current) =>
      current.map((thread) =>
        thread.projectId === projectId ? { ...thread, projectId: undefined } : thread,
      ),
    )
    setSelectedProject(null)
    setToast('Project deleted. Chats were kept.')
    setTimeout(() => setToast(''), 2200)
  }

  const regenerate = () => {
    if (busy || !currentThread) return
    const base = messages.at(-1)?.role === 'assistant' ? messages.slice(0, -1) : messages
    if (base.length) void getResponse(base, currentThread)
  }

  const openShare = (thread?: Thread) => {
    const selected =
      thread ??
      threads.find((item) => item.id === currentThread) ??
      (messages.length
        ? {
            id: 'current',
            title: 'Julius chat',
            messages,
            updatedAt: Date.now(),
          }
        : null)
    if (!selected) {
      setToast('Start a chat before sharing')
      setTimeout(() => setToast(''), 1800)
      return
    }
    const baseUrl = window.location.href.split('#')[0]
    setTargetThread(selected.id)
    setShareUrl(`${baseUrl}#share=${encodeShare(selected)}`)
    setModal('share')
  }

  const share = async () => {
    if (!shareUrl) return
    const shareData = {
      title: threads.find((thread) => thread.id === targetThread)?.title ?? 'Julius chat',
      text: 'Continue this conversation with Julius.',
      url: shareUrl,
    }
    try {
      if (navigator.share) await navigator.share(shareData)
      else {
        await copyToClipboard(shareUrl)
        setToast('Link copied')
        setTimeout(() => setToast(''), 1800)
      }
    } catch {
      // The user can dismiss the native share sheet.
    }
  }

  const home = messages.length === 0
  const aiConfigured = hasConfiguredAi(connection)
  const filteredThreads = searchQuery.trim()
    ? threads.filter((t) => {
        const q = searchQuery.toLowerCase()
        return (
          t.title.toLowerCase().includes(q) ||
          t.messages.some((m) => m.text.toLowerCase().includes(q))
        )
      })
    : threads

  const exportThread = (thread?: Thread) => {
    const selected =
      thread ??
      threads.find((item) => item.id === currentThread) ??
      (messages.length
        ? { id: 'current', title: 'Julius chat', messages, updatedAt: Date.now() }
        : null)
    if (!selected) return
    const slug =
      selected.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40) || 'julius-chat'
    triggerFileDownload(`${slug}.md`, exportThreadToMarkdown(selected), 'text/markdown;charset=utf-8')
    notify('Exported Markdown')
  }

  const testConnection = async () => {
    setConnectionTest({ status: 'testing', message: 'Checking connection…' })
    try {
      if (connection.mode === 'openai') {
        const base = normalizeBaseUrl(connection.apiBaseUrl)
        if (!base) throw new Error('Enter a valid API Base URL')
        const headers: Record<string, string> = {}
        if (connection.apiKey.trim()) headers.Authorization = `Bearer ${connection.apiKey.trim()}`
        const res = await fetch(`${base}/models`, {
          headers,
          signal: AbortSignal.timeout(8000),
        })
        if (!res.ok) throw new Error(`Provider returned HTTP ${res.status}`)
        setConnectionTest({ status: 'ok', message: 'Direct API endpoint reachable.' })
      } else {
        const base = getActiveBackendBase(connection)
        if (IS_STATIC_EXPORT && !base) {
          throw new Error('Enter a Julius Backend URL or switch to Browser Direct mode.')
        }
        const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(8000) })
        if (!res.ok) throw new Error(`Health check failed (HTTP ${res.status})`)
        const data = (await res.json()) as { ok?: boolean; aiConfigured?: boolean }
        if (!data.ok) throw new Error('Invalid health payload')
        setConnectionTest({
          status: 'ok',
          message: data.aiConfigured
            ? 'Julius backend connected with NVIDIA AI key.'
            : 'Backend reachable, but NVIDIA_API_KEY is not set on server.',
        })
      }
    } catch (err) {
      setConnectionTest({
        status: 'error',
        message: err instanceof Error ? err.message : 'Connection failed.',
      })
    }
  }

  return (
    <div data-theme={theme} className="relative flex h-dvh overflow-hidden bg-obsidian">
      {!collapsed && (
        <div
          className="fixed inset-0 z-20 bg-black/45 lg:hidden"
          onClick={() => setCollapsed(true)}
          aria-hidden
        />
      )}
      <aside
        className={`h-full shrink-0 overflow-hidden border-r border-white/6 bg-obsidian transition-[width] duration-300 max-lg:absolute max-lg:z-30 ${
          collapsed ? 'pointer-events-none w-0 border-r-0' : 'pointer-events-auto w-[260px]'
        }`}
      >
        <div className="flex h-full w-[260px] flex-col px-3 py-3">
          <div className="relative flex h-10 items-center justify-center px-10">
            <JuliusBrand />
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="Collapse sidebar"
              className="absolute right-1 rounded-lg p-1.5 text-titanium hover:bg-white/5 hover:text-alabaster"
            >
              <I.SidebarIcon size={18} />
            </button>
          </div>
          <button
            type="button"
            onClick={newChat}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-gold py-2.5 text-sm font-bold text-[#18181b] transition hover:brightness-110"
          >
            <I.PlusIcon size={16} /> New chat
          </button>
          <div className="relative mt-3">
            <I.SearchIcon
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-titanium"
            />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search chats (⌘K)"
              aria-label="Search chats"
              className="w-full rounded-lg border border-white/8 bg-slate/70 py-1.5 pl-8 pr-7 text-xs text-alabaster outline-none transition placeholder:text-titanium/70 focus:border-gold/50"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-titanium hover:text-alabaster"
              >
                <I.CloseIcon size={12} />
              </button>
            )}
          </div>
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="px-3 pb-2 text-xs font-semibold uppercase tracking-[0.12em] text-titanium/70">
              {searchQuery.trim() ? `Matches (${filteredThreads.length})` : 'Recent'}
            </div>
            {filteredThreads.length ? (
              filteredThreads.map((thread) => (
                <ThreadMenu
                  key={thread.id}
                  thread={thread}
                  projects={projects}
                  active={currentThread === thread.id}
                  onOpen={() => openThread(thread)}
                  onRename={() => openRename(thread)}
                  onShare={() => openShare(thread)}
                  onExport={() => exportThread(thread)}
                  onAssign={(projectId) => assignThread(thread.id, projectId)}
                  onDelete={() => deleteThread(thread.id)}
                />
              ))
            ) : (
              <p className="px-3 py-2 text-sm leading-5 text-titanium/70">
                {searchQuery.trim() ? 'No matching chats.' : 'Your chats will appear here.'}
              </p>
            )}
          </div>
          <div className="mb-2 rounded-xl border border-graphite/80 bg-slate/50 p-1">
            <button
              type="button"
              onClick={() => {
                setSelectedProject(null)
                setModal('projects')
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium text-titanium transition hover:bg-slate hover:text-alabaster"
            >
              <I.FolderIcon size={17} className="shrink-0" />
              <span>Projects</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setSettingsSection('profile')
              setModal('settings')
            }}
            className="flex w-full items-center gap-2.5 border-t border-white/8 px-2 pt-3 text-left transition hover:opacity-90"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-gold text-xs font-bold text-[#18181b]">
              {profileName
                .split(/\s+/)
                .map((part) => part[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-bold text-alabaster">
              {profileName}
            </span>
            <I.GearIcon size={17} className="ml-auto shrink-0 text-titanium" />
          </button>
        </div>
      </aside>

      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between px-4">
          <div className="flex items-center gap-2">
            {collapsed && (
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                aria-label="Expand sidebar"
                className="rounded-lg p-1.5 text-titanium hover:bg-white/5 hover:text-alabaster"
              >
                <I.SidebarIcon size={18} />
              </button>
            )}
            <ModelSelector
              model={model}
              effort={thinkingEffort}
              tone={tone}
              directModelLabel={
                connection.mode === 'openai' ? connection.directModel.trim() || 'Direct Model' : undefined
              }
              onModelChange={setModel}
              onEffortChange={setThinkingEffort}
              onToneChange={setTone}
            />
          </div>
          <div className="flex items-center gap-2">
            {(IS_STATIC_EXPORT || connection.mode !== 'auto') && (
              <button
                type="button"
                onClick={() => {
                  setSettingsSection('connection')
                  setModal('settings')
                }}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  aiConfigured
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                    : 'border-gold/40 bg-gold/10 text-gold hover:bg-gold/15'
                }`}
              >
                <I.GlobeIcon size={13} />
                <span>
                  {connection.mode === 'openai'
                    ? 'Direct AI'
                    : aiConfigured
                      ? 'Remote Server'
                      : 'Connect AI'}
                </span>
              </button>
            )}
            {!home && (
              <>
                <button
                  type="button"
                  onClick={() => exportThread()}
                  aria-label="Export Markdown"
                  title="Export Markdown"
                  className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/4 px-3 py-1.5 text-[13px] text-alabaster transition hover:bg-graphite sm:flex"
                >
                  <I.DownloadIcon size={14} /> Export
                </button>
                <button
                  type="button"
                  onClick={() => openShare()}
                  className="flex items-center gap-2 rounded-full border border-white/10 bg-white/4 px-4 py-1.5 text-[13px] text-alabaster transition hover:bg-graphite"
                >
                  <I.ShareIcon size={14} /> Share
                </button>
              </>
            )}
          </div>
        </header>

        {home ? (
          <section className="flex flex-1 flex-col items-center justify-center px-5 pb-12">
            <div className="rise flex w-full max-w-[740px] flex-col items-center">
              <div className="relative mb-7">
                <div className="absolute -inset-12 -z-10 rounded-full bg-gold/8 blur-3xl" />
                <JuliusBrand large />
              </div>
              <div className="w-full">
                <Composer busy={busy} onSend={send} onStop={() => aborter.current?.abort()} />
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    disabled={busy}
                    onClick={() => send(item.prompt)}
                    className="rounded-full border border-white/10 bg-slate/70 px-3.5 py-1.5 text-xs font-medium text-titanium transition hover:border-gold/50 hover:text-alabaster disabled:opacity-40"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {IS_STATIC_EXPORT && !aiConfigured && (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2 rounded-xl border border-gold/25 bg-slate/80 px-4 py-2.5 text-xs text-titanium">
                  <span>Static GitHub Pages build — connect a server or API key to chat:</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsSection('connection')
                      setModal('settings')
                    }}
                    className="font-bold text-gold hover:underline"
                  >
                    Configure Connection
                  </button>
                  <span>·</span>
                  <a
                    href={GITHUB_CODESPACES_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="font-bold text-alabaster hover:underline"
                  >
                    Launch GitHub Codespace →
                  </a>
                </div>
              )}
            </div>
          </section>
        ) : (
          <>
            <div
              ref={scrollArea}
              onScroll={handleScroll}
              className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
            >
              <div className="mx-auto w-full max-w-[740px] space-y-8 px-5 pb-10 pt-4">
                {messages.map((message, index) =>
                  message.role === 'user' ? (
                    <UserBubble
                      key={message.id}
                      message={message}
                      disabled={busy}
                      onSaveEdit={(nextText) => {
                        if (!currentThread || busy) return
                        const updated = [
                          ...messages.slice(0, index),
                          { ...message, text: nextText },
                        ]
                        stickToBottom.current = true
                        setShowScrollBottom(false)
                        void getResponse(updated, currentThread)
                      }}
                    />
                  ) : (
                    <article key={message.id} className="rise">
                      {busy && index === messages.length - 1 ? (
                        <>
                          <div className="mb-3">
                            <ActivityPreview
                              active
                              thinkingText={liveThinking}
                              searches={liveSearches}
                              open={activityOpen}
                              onToggle={() => setActivityOpen((current) => !current)}
                            />
                          </div>
                          <ResearchImagesStrip searches={liveSearches} />
                          <PdfCardsStrip pdfs={livePdfs} />
                        </>
                      ) : (
                        message.activity && (
                          <>
                            <div className="mb-3">
                              <ActivityPreview
                                thinkingText={message.activity.thinkingText}
                                searches={message.activity.searches}
                                durationMs={message.activity.durationMs}
                              />
                            </div>
                            <ResearchImagesStrip searches={message.activity.searches} />
                            <PdfCardsStrip pdfs={message.activity.pdfs} />
                          </>
                        )
                      )}
                      {message.text ? (
                        <MessageText text={message.text} />
                      ) : busy ? null : (
                        <p className="text-titanium">No response received.</p>
                      )}
                      {(!busy || index < messages.length - 1) && message.text && (
                        <Actions
                          text={message.text}
                          onRegenerate={index === messages.length - 1 ? regenerate : undefined}
                        />
                      )}
                    </article>
                  ),
                )}
              </div>
            </div>
            <div className="relative shrink-0 bg-gradient-to-t from-obsidian via-obsidian to-transparent px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-5 sm:pb-5">
              {showScrollBottom && (
                <button
                  type="button"
                  onClick={() => {
                    stickToBottom.current = true
                    setShowScrollBottom(false)
                    scrollArea.current?.scrollTo({
                      top: scrollArea.current.scrollHeight,
                      behavior: 'smooth',
                    })
                  }}
                  aria-label="Jump to bottom"
                  className="absolute -top-11 left-1/2 z-20 grid size-9 -translate-x-1/2 place-items-center rounded-full border border-graphite/80 bg-slate text-alabaster shadow-lg transition hover:bg-gold hover:text-[#18181b]"
                >
                  <I.ChevronDown size={16} />
                </button>
              )}
              <div className="mx-auto max-w-[740px]">
                <Composer busy={busy} onSend={send} onStop={() => aborter.current?.abort()} />
                <p className="mt-2 text-center text-[11px] text-titanium/70">
                  Julius can make mistakes. Verify important information.
                </p>
              </div>
            </div>
          </>
        )}
      </main>

      {modal === 'projects' && (
        <Modal large title="Projects" onClose={() => setModal(null)}>
          <div className="mt-5 grid h-[min(70vh,620px)] min-h-[480px] gap-5 sm:grid-cols-[220px_1fr]">
            <aside className="flex flex-col border-white/8 sm:border-r sm:pr-4">
              <nav className="space-y-1" aria-label="Project tabs">
                <button
                  type="button"
                  onClick={() => setSelectedProject(null)}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${
                    selectedProject === null
                      ? 'bg-graphite font-bold text-alabaster'
                      : 'text-titanium hover:bg-white/5 hover:text-alabaster'
                  }`}
                >
                  <I.LayersIcon size={16} /> All projects
                </button>
                {projects.map((project) => (
                  <button
                    type="button"
                    key={project.id}
                    onClick={() => setSelectedProject(project.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${
                      selectedProject === project.id
                        ? 'bg-graphite font-bold text-alabaster'
                        : 'text-titanium hover:bg-white/5 hover:text-alabaster'
                    }`}
                  >
                    <I.FolderIcon size={16} />
                    <span className="truncate">{project.name}</span>
                    <span className="ml-auto text-[11px] font-normal text-titanium">
                      {threads.filter((thread) => thread.projectId === project.id).length}
                    </span>
                  </button>
                ))}
              </nav>
              {showNewProject ? (
                <form
                  className="mt-auto space-y-2 pt-4"
                  onSubmit={(event) => {
                    event.preventDefault()
                    createProject()
                  }}
                >
                  <label htmlFor="project-name" className="text-xs font-bold text-titanium">
                    Project name
                  </label>
                  <input
                    id="project-name"
                    autoFocus
                    value={newProjectName}
                    maxLength={48}
                    onChange={(event) => setNewProjectName(event.target.value)}
                    placeholder="Research sprint"
                    className="w-full rounded-lg border border-white/10 bg-obsidian px-3 py-2 text-sm text-alabaster outline-none focus:border-gold/60"
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={!newProjectName.trim()}
                      className="flex-1 rounded-lg bg-gold px-3 py-2 text-xs font-bold text-[#18181b] disabled:opacity-40"
                    >
                      Create
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowNewProject(false)
                        setNewProjectName('')
                      }}
                      className="rounded-lg border border-white/10 px-3 py-2 text-xs text-titanium hover:text-alabaster"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowNewProject(true)}
                  className="mt-auto flex items-center justify-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm font-bold text-alabaster transition hover:border-gold/40 hover:bg-white/5"
                >
                  <I.PlusIcon size={15} /> New project
                </button>
              )}
            </aside>
            <section className="min-w-0">
              {selectedProject === null ? (
                <>
                  <div>
                    <h3 className="text-xl font-bold text-alabaster">Your projects</h3>
                    <p className="mt-1 text-sm text-titanium">
                      Group related conversations into focused workspaces.
                    </p>
                  </div>
                  {projects.length ? (
                    <div className="mt-5 grid gap-3 sm:grid-cols-2">
                      {projects.map((project) => {
                        const count = threads.filter(
                          (thread) => thread.projectId === project.id,
                        ).length
                        return (
                          <button
                            type="button"
                            key={project.id}
                            onClick={() => setSelectedProject(project.id)}
                            className="rounded-xl border border-white/8 bg-obsidian p-5 text-center transition hover:border-gold/35 hover:bg-white/3"
                          >
                            <span className="mx-auto grid size-10 place-items-center rounded-lg bg-gold/12 text-gold">
                              <I.FolderIcon size={18} />
                            </span>
                            <span className="mt-4 block truncate font-bold text-alabaster">
                              {project.name}
                            </span>
                            <span className="mt-1 block text-xs text-titanium">
                              {count} {count === 1 ? 'chat' : 'chats'}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="mt-8 rounded-xl border border-dashed border-white/12 bg-obsidian px-5 py-16 text-center">
                      <I.FolderPlusIcon size={26} className="mx-auto text-gold" />
                      <p className="mt-3 text-sm font-bold text-alabaster">No projects yet</p>
                      <p className="mt-1 text-xs text-titanium">
                        Create one, then add chats from their three-dot menus.
                      </p>
                    </div>
                  )}
                </>
              ) : (
                (() => {
                  const project = projects.find((item) => item.id === selectedProject)
                  if (!project) return null
                  const projectThreads = threads.filter((thread) => thread.projectId === project.id)
                  return (
                    <>
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <h3 className="text-xl font-bold text-alabaster">{project.name}</h3>
                          <p className="mt-1 text-sm text-titanium">
                            {projectThreads.length}{' '}
                            {projectThreads.length === 1 ? 'conversation' : 'conversations'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => deleteProject(project.id)}
                          aria-label={`Delete ${project.name}`}
                          className="rounded-lg p-2 text-titanium transition hover:bg-crimson/20 hover:text-[#d98a8a]"
                        >
                          <I.TrashIcon size={17} />
                        </button>
                      </div>
                      {projectThreads.length ? (
                        <div className="mt-5 max-h-[500px] space-y-3 overflow-y-auto pr-1">
                          {projectThreads.map((thread) => {
                            const latestUserMessage = [...thread.messages]
                              .reverse()
                              .find((message) => message.role === 'user')
                            const sourceMessages = thread.messages.filter(
                              (message) => message.imageName,
                            )
                            const previewImages = sourceMessages
                              .filter((message) => message.imageDataUrl)
                              .slice(0, 3)
                            return (
                              <div
                                key={thread.id}
                                className="rounded-xl border border-white/8 bg-obsidian p-4"
                              >
                                <div className="flex items-start gap-3">
                                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-gold/10 text-gold">
                                    <I.LayersIcon size={16} />
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setModal(null)
                                      openThread(thread)
                                    }}
                                    className="min-w-0 flex-1 text-left"
                                  >
                                    <span className="block truncate text-sm font-bold text-alabaster">
                                      {thread.title}
                                    </span>
                                    <span className="mt-1 line-clamp-2 block text-xs leading-5 text-titanium">
                                      {latestUserMessage?.text || 'No user message preview'}
                                    </span>
                                  </button>
                                  {previewImages.length > 0 && (
                                    <div className="flex -space-x-2">
                                      {previewImages.map((message) => (
                                        <div
                                          key={message.id}
                                          className="relative size-11 overflow-hidden rounded-lg border-2 border-obsidian bg-graphite"
                                        >
                                          <Image
                                            src={message.imageDataUrl!}
                                            alt={message.imageName ?? 'Project source'}
                                            fill
                                            unoptimized
                                            sizes="44px"
                                            className="object-cover"
                                          />
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => assignThread(thread.id, undefined)}
                                    aria-label={`Remove ${thread.title} from project`}
                                    className="rounded-lg p-2 text-titanium hover:bg-white/5 hover:text-alabaster"
                                  >
                                    <I.CloseIcon size={15} />
                                  </button>
                                </div>
                                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/6 pt-3">
                                  <span className="text-[11px] text-titanium">
                                    {thread.messages.length}{' '}
                                    {thread.messages.length === 1 ? 'message' : 'messages'}
                                  </span>
                                  {sourceMessages.map((message) => (
                                    <span
                                      key={message.id}
                                      className="flex max-w-48 items-center gap-1.5 rounded-md bg-white/5 px-2 py-1 text-[11px] text-titanium"
                                    >
                                      <I.FileIcon size={12} className="shrink-0 text-gold" />
                                      <span className="truncate">{message.imageName}</span>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="mt-8 rounded-xl border border-dashed border-white/12 bg-obsidian px-5 py-10 text-center">
                          <p className="text-sm font-bold text-alabaster">This project is empty</p>
                          <p className="mt-1 text-xs text-titanium">
                            Use a chat’s three-dot menu to add it here.
                          </p>
                        </div>
                      )}
                    </>
                  )
                })()
              )}
            </section>
          </div>
        </Modal>
      )}
      {modal === 'share' && (
        <Modal title="Share chat" onClose={() => setModal(null)}>
          <div className="mt-5 rounded-xl border border-white/8 bg-obsidian p-4">
            <span className="grid size-10 place-items-center rounded-xl bg-gold/12 text-gold">
              <I.LinkIcon size={19} />
            </span>
            <h3 className="mt-4 font-bold text-alabaster">Anyone with this link can continue</h3>
            <p className="mt-1 text-sm leading-6 text-titanium">
              The link contains a text-only snapshot of this conversation. Images and future
              messages stay private.
            </p>
          </div>
          <label htmlFor="share-link" className="mt-4 block text-xs font-bold text-titanium">
            Share link
          </label>
          <div className="mt-1.5 flex gap-2">
            <input
              id="share-link"
              readOnly
              value={shareUrl}
              onFocus={(event) => event.currentTarget.select()}
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-obsidian px-3 py-2.5 font-mono text-xs text-alabaster outline-none focus:border-gold/60"
            />
            <button
              type="button"
              onClick={() => {
                void copyToClipboard(shareUrl)
                setToast('Link copied')
                setTimeout(() => setToast(''), 1800)
              }}
              className="rounded-lg bg-gold px-4 py-2.5 text-sm font-bold text-[#18181b] transition hover:brightness-110"
            >
              Copy
            </button>
          </div>
          <button
            type="button"
            onClick={() => void share()}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-white/10 py-2.5 text-sm font-bold text-alabaster transition hover:bg-white/5"
          >
            <I.ShareIcon size={15} /> More share options
          </button>
        </Modal>
      )}
      {modal === 'rename' && (
        <Modal title="Rename chat" onClose={() => setModal(null)}>
          <form
            className="mt-5"
            onSubmit={(event) => {
              event.preventDefault()
              saveRename()
            }}
          >
            <label htmlFor="chat-title" className="text-xs font-bold text-titanium">
              Chat title
            </label>
            <input
              id="chat-title"
              autoFocus
              value={renameValue}
              maxLength={80}
              onChange={(event) => setRenameValue(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-obsidian px-3 py-2.5 text-sm text-alabaster outline-none focus:border-gold/60"
            />
            <button
              type="submit"
              disabled={!renameValue.trim()}
              className="mt-4 w-full rounded-lg bg-gold py-2.5 text-sm font-bold text-[#18181b] transition hover:brightness-110 disabled:opacity-40"
            >
              Save title
            </button>
          </form>
        </Modal>
      )}
      {modal === 'settings' && (
        <Modal wide title="Settings" onClose={() => setModal(null)}>
          <div className="mt-5 grid gap-5 sm:grid-cols-[180px_1fr]">
            <nav className="space-y-1" aria-label="Settings sections">
              {(
                [
                  ['profile', 'Profile', I.UserIcon],
                  ['connection', 'Connection', I.GlobeIcon],
                  ['appearance', 'Appearance', I.SunIcon],
                  ['data', 'Data controls', I.DatabaseIcon],
                ] as const
              ).map(([section, label, Icon]) => (
                <button
                  key={section}
                  type="button"
                  onClick={() => setSettingsSection(section)}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${
                    settingsSection === section
                      ? 'bg-graphite font-bold text-alabaster'
                      : 'text-titanium hover:bg-white/5 hover:text-alabaster'
                  }`}
                >
                  <Icon size={16} />
                  {label}
                </button>
              ))}
            </nav>
            <div className="max-h-[65vh] min-h-[280px] overflow-y-auto border-white/8 pr-1 sm:border-l sm:pl-5">
              {settingsSection === 'profile' && (
                <section>
                  <h3 className="font-bold text-alabaster">Your profile</h3>
                  <p className="mt-1 text-sm text-titanium">
                    This name and custom guidance apply across your Julius workspace.
                  </p>
                  <div className="mt-5 flex items-center gap-4">
                    <span className="grid size-14 place-items-center rounded-full bg-gold text-lg font-bold text-[#18181b]">
                      {profileName
                        .split(/\s+/)
                        .map((part) => part[0])
                        .join('')
                        .slice(0, 2)
                        .toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <label className="text-xs font-bold text-titanium" htmlFor="profile-name">
                        Display name
                      </label>
                      <input
                        id="profile-name"
                        value={profileName}
                        maxLength={48}
                        onChange={(event) => setProfileName(event.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-white/10 bg-obsidian px-3 py-2.5 text-sm text-alabaster outline-none transition focus:border-gold/60"
                      />
                    </div>
                  </div>
                  <div className="mt-5">
                    <label
                      className="text-xs font-bold text-titanium"
                      htmlFor="custom-instructions"
                    >
                      Custom instructions (optional)
                    </label>
                    <textarea
                      id="custom-instructions"
                      rows={3}
                      maxLength={2000}
                      value={customInstructions}
                      onChange={(event) => setCustomInstructions(event.target.value)}
                      placeholder="e.g. Prefer concise TypeScript examples, show step-by-step math proofs, or respond in Spanish."
                      className="mt-1.5 w-full resize-y rounded-lg border border-white/10 bg-obsidian px-3 py-2.5 text-sm text-alabaster outline-none transition focus:border-gold/60"
                    />
                  </div>
                  <div className="mt-4 rounded-xl border border-white/8 bg-obsidian p-4">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <p className="text-sm font-bold text-alabaster">Julius Web Open Source</p>
                        <p className="mt-0.5 text-xs text-titanium">
                          MIT Licensed · Full local &amp; cloud support
                        </p>
                      </div>
                      <a
                        href={GITHUB_REPO_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg border border-white/10 px-2.5 py-1 text-xs font-bold text-gold transition hover:bg-white/5"
                      >
                        GitHub
                      </a>
                    </div>
                  </div>
                </section>
              )}
              {settingsSection === 'connection' && (
                <section className="space-y-4">
                  <div>
                    <h3 className="font-bold text-alabaster">AI Connection</h3>
                    <p className="mt-1 text-xs leading-5 text-titanium">
                      Use the built-in server (local, Codespaces, Vercel, Render) or connect a
                      remote Julius backend / OpenAI-compatible API directly from your browser.
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        ['auto', 'Auto Server'],
                        ['backend', 'Remote Backend'],
                        ['openai', 'Browser Direct'],
                      ] as Array<[ConnectionMode, string]>
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setConnection((prev) => ({ ...prev, mode: m }))
                          setConnectionTest({ status: 'idle', message: '' })
                        }}
                        className={`rounded-lg border px-2.5 py-2 text-xs font-bold transition ${
                          connection.mode === m
                            ? 'border-gold bg-gold/10 text-alabaster'
                            : 'border-white/10 bg-obsidian text-titanium hover:text-alabaster'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {connection.mode !== 'openai' ? (
                    <div className="space-y-3 rounded-xl border border-white/8 bg-obsidian p-3.5">
                      <div>
                        <label htmlFor="backend-url" className="text-xs font-bold text-titanium">
                          Julius Server URL{' '}
                          {!IS_STATIC_EXPORT && connection.mode === 'auto'
                            ? '(leave blank for same-origin)'
                            : ''}
                        </label>
                        <input
                          id="backend-url"
                          value={connection.backendUrl}
                          onChange={(e) =>
                            setConnection((prev) => ({ ...prev, backendUrl: e.target.value }))
                          }
                          placeholder="https://your-julius-server.example.com or http://localhost:3000"
                          className="mt-1.5 w-full rounded-lg border border-white/10 bg-slate px-3 py-2 text-xs text-alabaster outline-none focus:border-gold/60"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-titanium">
                        <a
                          href={GITHUB_CODESPACES_URL}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-lg bg-gold px-3 py-1.5 font-bold text-[#18181b] transition hover:brightness-105"
                        >
                          Launch GitHub Codespace
                        </a>
                        <span>Runs full Next.js + NVIDIA_API_KEY secret directly on GitHub.</span>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border border-white/8 bg-obsidian p-3.5">
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          {
                            name: 'OpenRouter',
                            base: 'https://openrouter.ai/api/v1',
                            model: 'meta-llama/llama-3.3-70b-instruct:free',
                          },
                          {
                            name: 'Groq',
                            base: 'https://api.groq.com/openai/v1',
                            model: 'llama-3.3-70b-versatile',
                          },
                          {
                            name: 'Local Ollama',
                            base: 'http://localhost:11434/v1',
                            model: 'llama3.2',
                          },
                          {
                            name: 'OpenAI',
                            base: 'https://api.openai.com/v1',
                            model: 'gpt-4o-mini',
                          },
                        ].map((preset) => (
                          <button
                            key={preset.name}
                            type="button"
                            onClick={() =>
                              setConnection((prev) => ({
                                ...prev,
                                apiBaseUrl: preset.base,
                                directModel: preset.model,
                              }))
                            }
                            className="rounded-md border border-white/10 bg-slate px-2 py-1 text-[11px] text-titanium transition hover:border-gold/50 hover:text-alabaster"
                          >
                            {preset.name}
                          </button>
                        ))}
                      </div>
                      <div>
                        <label htmlFor="api-base" className="text-xs font-bold text-titanium">
                          OpenAI-Compatible Base URL
                        </label>
                        <input
                          id="api-base"
                          value={connection.apiBaseUrl}
                          onChange={(e) =>
                            setConnection((prev) => ({ ...prev, apiBaseUrl: e.target.value }))
                          }
                          placeholder="https://openrouter.ai/api/v1"
                          className="mt-1 w-full rounded-lg border border-white/10 bg-slate px-3 py-2 text-xs text-alabaster outline-none focus:border-gold/60"
                        />
                      </div>
                      <div>
                        <label htmlFor="direct-model" className="text-xs font-bold text-titanium">
                          Model ID
                        </label>
                        <input
                          id="direct-model"
                          value={connection.directModel}
                          onChange={(e) =>
                            setConnection((prev) => ({ ...prev, directModel: e.target.value }))
                          }
                          placeholder="meta-llama/llama-3.3-70b-instruct:free"
                          className="mt-1 w-full rounded-lg border border-white/10 bg-slate px-3 py-2 text-xs text-alabaster outline-none focus:border-gold/60"
                        />
                      </div>
                      <div>
                        <label htmlFor="direct-key" className="text-xs font-bold text-titanium">
                          API Key (stored only in your browser localStorage)
                        </label>
                        <input
                          id="direct-key"
                          type="password"
                          value={connection.apiKey}
                          onChange={(e) =>
                            setConnection((prev) => ({ ...prev, apiKey: e.target.value }))
                          }
                          placeholder="Optional for local Ollama"
                          className="mt-1 w-full rounded-lg border border-white/10 bg-slate px-3 py-2 text-xs text-alabaster outline-none focus:border-gold/60"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void testConnection()}
                      disabled={connectionTest.status === 'testing'}
                      className="rounded-lg border border-white/15 bg-obsidian px-3.5 py-2 text-xs font-bold text-alabaster transition hover:border-gold/50 disabled:opacity-50"
                    >
                      {connectionTest.status === 'testing' ? 'Testing…' : 'Test connection'}
                    </button>
                    {connectionTest.message && (
                      <span
                        className={`text-xs ${
                          connectionTest.status === 'ok'
                            ? 'text-emerald-400'
                            : connectionTest.status === 'error'
                              ? 'text-[#e3a9a9]'
                              : 'text-titanium'
                        }`}
                      >
                        {connectionTest.message}
                      </span>
                    )}
                  </div>
                </section>
              )}
              {settingsSection === 'appearance' && (
                <section>
                  <h3 className="font-bold text-alabaster">Appearance</h3>
                  <p className="mt-1 text-sm text-titanium">
                    Choose how Julius looks on this device.
                  </p>
                  <div className="mt-5 grid grid-cols-2 gap-3">
                    {(['light', 'dark'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        onClick={() => setTheme(option)}
                        className={`rounded-xl border p-4 text-left transition ${
                          theme === option
                            ? 'border-gold bg-gold/10'
                            : 'border-white/10 bg-obsidian hover:border-gold/40'
                        }`}
                      >
                        <span className="flex items-center gap-2 font-bold capitalize text-alabaster">
                          {option === 'light' ? <I.SunIcon size={17} /> : <I.MoonIcon size={17} />}
                          {option}
                        </span>
                        <span className="mt-2 block text-xs text-titanium">
                          {option === 'light' ? 'Bright and clear' : 'Easy on the eyes'}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {settingsSection === 'data' && (
                <section className="space-y-3">
                  <div>
                    <h3 className="font-bold text-alabaster">Data controls</h3>
                    <p className="mt-1 text-sm text-titanium">
                      Conversations are stored only in this browser on this device.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-obsidian p-4">
                    <div>
                      <p className="text-sm font-bold text-alabaster">Export or restore backup</p>
                      <p className="mt-0.5 text-xs text-titanium">
                        Save or restore all chats and projects as JSON.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        ref={importInputRef}
                        type="file"
                        accept="application/json,.json"
                        className="hidden"
                        onChange={(event) => {
                          const file = event.target.files?.[0]
                          event.target.value = ''
                          if (!file) return
                          void file
                            .text()
                            .then((raw) => {
                              const parsed = JSON.parse(raw) as {
                                threads?: Thread[]
                                projects?: Project[]
                              }
                              if (Array.isArray(parsed.threads)) setThreads(parsed.threads)
                              if (Array.isArray(parsed.projects)) setProjects(parsed.projects)
                              notify('Backup imported')
                            })
                            .catch(() => notify('Invalid backup JSON'))
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => importInputRef.current?.click()}
                        className="rounded-lg border border-white/15 px-3 py-2 text-xs font-bold text-alabaster transition hover:border-gold/50"
                      >
                        Import
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          triggerFileDownload(
                            `julius-backup-${new Date().toISOString().slice(0, 10)}.json`,
                            JSON.stringify({ version: 1, threads, projects }, null, 2),
                            'application/json',
                          )
                          notify('Backup exported')
                        }}
                        className="rounded-lg bg-gold px-3 py-2 text-xs font-bold text-[#18181b] transition hover:brightness-105"
                      >
                        Export JSON
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-white/8 bg-obsidian p-4">
                    <div>
                      <p className="text-sm font-bold text-alabaster">Clear conversation history</p>
                      <p className="mt-0.5 text-xs text-titanium">
                        Permanently removes all local chats.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setThreads([])
                        setMessages([])
                        setCurrentThread(null)
                        localStorage.removeItem(STORAGE_KEY)
                        if (window.location.hash.startsWith('#share=')) {
                          window.history.replaceState(
                            null,
                            '',
                            `${window.location.pathname}${window.location.search}`,
                          )
                        }
                        setToast('Conversation history cleared')
                        setTimeout(() => setToast(''), 1800)
                      }}
                      className="shrink-0 rounded-lg border border-crimson/60 px-3 py-2 text-xs font-bold text-[#d98a8a] transition hover:bg-crimson/20"
                    >
                      Clear history
                    </button>
                  </div>
                </section>
              )}
            </div>
          </div>
        </Modal>
      )}
      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-alabaster px-4 py-2 text-sm text-obsidian shadow-xl">
          {toast}
        </div>
      )}
    </div>
  )
}
