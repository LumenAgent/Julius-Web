'use client'

import Image from 'next/image'
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from 'react'
import { CameraModal } from './CameraModal'
import { JuliusBrand } from './JuliusLogo'
import { RichMessage } from './RichMessage'
import { copyToClipboard } from '@/lib/copy'
import { pickBestVoice, prepareSpeechChunks } from '@/lib/speech'
import {
  formatBytes,
  isSupportedUploadFile,
  parseClientFile,
  renderPdfDataUrlToImages,
  type ParsedAttachment,
  type PdfTextSpan,
} from '@/lib/file-parser'
import { clearAllMediaBlobs, getMediaBlob, saveMediaBlob } from '@/lib/media-store'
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
  dataUrl?: string
}

type BackendStep = {
  phase: string
  label: string
  detail?: string
}

type MessageAttachment = {
  id: string
  kind: 'image' | 'pdf' | 'document'
  name: string
  mimeType: string
  sizeBytes: number
  pageCount?: number
  imageDataUrl?: string
  scannedPageImages?: string[]
  pdfBase64?: string
  textSpans?: PdfTextSpan[]
  textContent?: string
  truncated?: boolean
}

type ViewerItem = {
  kind: 'image' | 'pdf' | 'document'
  name: string
  src?: string
  mediaId?: string
  textContent?: string
  pageCount?: number
  sizeBytes?: number
}

function dataUrlToBlobUrl(dataUrl: string): string | null {
  try {
    const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
    if (!match) return null
    const mime = match[1]
    const binary = atob(match[2])
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime }))
  } catch {
    return null
  }
}

type Message = {
  id: string
  role: 'user' | 'assistant'
  text: string
  imageDataUrl?: string
  imageName?: string
  attachments?: MessageAttachment[]
  activity?: {
    thinkingText?: string
    searches?: SearchAction[]
    pdfs?: PdfAttachment[]
    steps?: BackendStep[]
    summaryLabel?: string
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
    const close = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) cb()
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [cb])
  return ref
}

function ModelSelector({
  model,
  effort,
  onModelChange,
  onEffortChange,
}: {
  model: string
  effort: ThinkingEffort
  onModelChange: (model: string) => void
  onEffortChange: (effort: ThinkingEffort) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useClickAway(() => setOpen(false))
  const modelLabel = MODELS.find((item) => item.value === model)?.label ?? MODELS[0].label

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label="Choose model and thinking effort"
        className="flex items-center gap-2 rounded-full border border-graphite/80 bg-slate/80 px-3 py-1.5 text-xs font-bold text-alabaster transition hover:bg-graphite"
      >
        {modelLabel}
        <I.ChevronDown size={13} />
      </button>
      {open && (
        <div className="rise absolute left-0 top-full z-40 mt-2 w-64 rounded-xl border border-graphite/80 bg-slate p-2 shadow-2xl">
          <p className="px-2 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-titanium">
            Model
          </p>
          {MODELS.map((item) => (
            <button
              type="button"
              key={item.value}
              onClick={() => onModelChange(item.value)}
              className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm text-alabaster transition hover:bg-graphite"
            >
              <span>
                <span className="block font-bold">{item.label}</span>
                <span className="mt-0.5 block text-xs font-normal text-titanium">
                  {item.hint}
                </span>
              </span>
              {item.value === model && <I.CheckIcon size={15} className="text-gold" />}
            </button>
          ))}
          <div className="my-2 border-t border-graphite/70" />
          <div className="flex items-center justify-between px-2">
            <div>
              <p className="text-xs font-bold text-alabaster">Thinking effort</p>
              <p className="mt-0.5 text-[11px] text-titanium">Applied to the next response</p>
            </div>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {(['off', 'medium', 'high'] as const).map((option) => (
              <button
                type="button"
                key={option}
                onClick={() => onEffortChange(option)}
                className={`rounded-lg border px-2.5 py-2 text-xs font-bold capitalize transition ${
                  effort === option
                    ? 'border-gold/60 bg-gold/10 text-alabaster'
                    : 'border-graphite/70 text-titanium hover:bg-graphite hover:text-alabaster'
                }`}
              >
                {option === 'off' ? 'Off' : option}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function AttachmentPreview({
  attachments,
  onOpen,
  onRemove,
}: {
  attachments: ParsedAttachment[]
  onOpen: (att: ParsedAttachment) => void
  onRemove: (id: string) => void
}) {
  if (attachments.length === 0) return null
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      {attachments.map((att) => (
        <div
          key={att.id}
          className="flex w-fit max-w-full items-center gap-2 rounded-xl border border-graphite/80 bg-obsidian p-1.5 pr-2 text-xs text-titanium"
        >
          <button
            type="button"
            onClick={() => onOpen(att)}
            className="flex min-w-0 items-center gap-2 text-left transition hover:opacity-85"
            title={`Open ${att.name}`}
          >
            {att.kind === 'image' && att.imageDataUrl ? (
              <div className="relative size-11 shrink-0 overflow-hidden rounded-lg border border-graphite/80 bg-graphite">
                <Image
                  src={att.imageDataUrl}
                  alt={`Preview of ${att.name}`}
                  fill
                  unoptimized
                  sizes="44px"
                  className="object-cover"
                />
              </div>
            ) : (
              <div className="grid size-11 shrink-0 place-items-center rounded-lg border border-graphite/80 bg-gold/15 text-alabaster">
                <I.FileIcon size={17} />
              </div>
            )}
            <div className="min-w-0">
              <span className="block max-w-44 truncate font-medium text-alabaster">{att.name}</span>
              <span className="block text-[10px] text-titanium">
                {att.kind === 'pdf' && att.pageCount
                  ? `PDF · ${att.pageCount} ${att.pageCount === 1 ? 'page' : 'pages'} · ${formatBytes(att.sizeBytes)}`
                  : formatBytes(att.sizeBytes)}
              </span>
            </div>
          </button>
          <button
            type="button"
            onClick={() => onRemove(att.id)}
            aria-label={`Remove ${att.name}`}
            className="rounded-md p-1 text-titanium transition hover:bg-graphite/50 hover:text-alabaster"
          >
            <I.CloseIcon size={14} />
          </button>
        </div>
      ))}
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
  onAssign,
  onDelete,
}: {
  thread: Thread
  projects: Project[]
  active: boolean
  onOpen: () => void
  onRename: () => void
  onShare: () => void
  onAssign: (projectId?: string) => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const [openUpward, setOpenUpward] = useState(false)
  const [showProjects, setShowProjects] = useState(false)
  const ref = useClickAway(() => {
    setOpen(false)
    setShowProjects(false)
  })
  const project = projects.find((item) => item.id === thread.projectId)

  return (
    <div
      ref={ref}
      className={`group relative flex items-center rounded-lg transition hover:bg-graphite/50 ${
        open ? 'z-30 bg-graphite/50' : active ? 'bg-graphite/50' : ''
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 truncate py-2 pl-3 pr-1 text-left text-sm text-titanium transition group-hover:text-alabaster"
      >
        <span className="block truncate">{thread.title}</span>
        {project && (
          <span className="mt-0.5 block truncate text-[10px] text-gold">{project.name}</span>
        )}
      </button>
      <button
        type="button"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          setOpenUpward(typeof window !== 'undefined' && rect.bottom + 220 > window.innerHeight)
          setOpen((v) => !v)
          setShowProjects(false)
        }}
        aria-label={`Actions for ${thread.title}`}
        aria-expanded={open}
        className={`mr-1 grid size-8 shrink-0 place-items-center rounded-md text-titanium transition hover:bg-graphite/80 hover:text-alabaster lg:size-7 ${
          open
            ? 'opacity-100'
            : 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 [@media(hover:none)]:!opacity-100'
        }`}
      >
        <I.MoreIcon size={17} />
      </button>
      {open && (
        <div
          className={`rise absolute right-0 z-40 w-[228px] rounded-xl border border-graphite/80 bg-slate p-1.5 shadow-2xl ${
            openUpward ? 'bottom-10' : 'top-10'
          }`}
        >
          {showProjects ? (
            <>
              <button
                type="button"
                onClick={() => setShowProjects(false)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-bold text-titanium hover:bg-graphite hover:text-alabaster"
              >
                <I.ChevronRight size={14} className="rotate-180 shrink-0" />
                <span className="truncate">Choose a project</span>
              </button>
              {thread.projectId && (
                <button
                  type="button"
                  onClick={() => {
                    onAssign(undefined)
                    setOpen(false)
                  }}
                  className="w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-alabaster hover:bg-graphite"
                >
                  No project
                </button>
              )}
              {projects.length ? (
                <div className="max-h-44 overflow-y-auto">
                  {projects.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() => {
                        onAssign(item.id)
                        setOpen(false)
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-alabaster hover:bg-graphite"
                    >
                      <span className="truncate">{item.name}</span>
                      {thread.projectId === item.id && (
                        <I.CheckIcon size={14} className="shrink-0 text-gold" />
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="whitespace-normal px-2.5 py-2 text-[11px] leading-4 text-titanium">
                  Create a project from the Projects tab below first.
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
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-alabaster hover:bg-graphite"
              >
                <I.EditIcon size={15} className="shrink-0" />
                <span>Rename</span>
              </button>
              <button
                type="button"
                onClick={() => setShowProjects(true)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-alabaster hover:bg-graphite"
              >
                <I.FolderPlusIcon size={15} className="shrink-0" />
                <span className="truncate">Add to project</span>
                <I.ChevronRight size={14} className="ml-auto shrink-0" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onShare()
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-alabaster hover:bg-graphite"
              >
                <I.LinkIcon size={15} className="shrink-0" />
                <span>Share chat</span>
              </button>
              <div className="my-1 border-t border-graphite/70" />
              <button
                type="button"
                onClick={() => {
                  onDelete()
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-[#d98a8a] hover:bg-crimson/20"
              >
                <I.TrashIcon size={15} className="shrink-0" />
                <span>Delete</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}


function Composer({
  busy,
  onSend,
  onStop,
  onOpenAttachment,
}: {
  busy: boolean
  onSend: (text: string, attachments: ParsedAttachment[]) => void
  onStop: () => void
  onOpenAttachment: (att: ParsedAttachment) => void
}) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<ParsedAttachment[]>([])
  const [parsingLabel, setParsingLabel] = useState('')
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

  const addParsedAttachment = (next: ParsedAttachment) => {
    setAttachments((prev) => [...prev, next].slice(0, 4))
    setError('')
    setAttachOpen(false)
    if (next.kind === 'image' && next.imageDataUrl) {
      const recentEntry: Attachment = { dataUrl: next.imageDataUrl, name: next.name }
      setRecentImages((prev) => {
        const updated = [
          recentEntry,
          ...prev.filter((item) => item.dataUrl !== recentEntry.dataUrl),
        ].slice(0, 5)
        try {
          localStorage.setItem(RECENT_IMAGES_KEY, JSON.stringify(updated))
        } catch {
          // Ignore storage quota overflow on large images
        }
        return updated
      })
    }
  }

  const attachRecentPhoto = (item: Attachment) => {
    fetch(item.dataUrl)
      .then((r) => r.blob())
      .then((blob) => {
        addParsedAttachment({
          id: uid(),
          kind: 'image',
          name: item.name,
          mimeType: blob.type || 'image/jpeg',
          sizeBytes: blob.size,
          imageDataUrl: item.dataUrl,
          blob,
        })
      })
      .catch(() => {
        addParsedAttachment({
          id: uid(),
          kind: 'image',
          name: item.name,
          mimeType: 'image/jpeg',
          sizeBytes: item.dataUrl.length,
          imageDataUrl: item.dataUrl,
          blob: new Blob(),
        })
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

  const processSelectedFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).slice(0, 4)
    if (incoming.length === 0) return
    setError('')
    setAttachOpen(false)
    for (const file of incoming) {
      if (!isSupportedUploadFile(file)) {
        setError('Upload images (PNG/JPEG/WebP), PDF, DOCX, or text/code files.')
        continue
      }
      try {
        setParsingLabel(`Reading ${file.name}…`)
        const parsed = await parseClientFile(file, (msg) => setParsingLabel(msg))
        addParsedAttachment(parsed)
      } catch (err) {
        setError(err instanceof Error ? err.message : `Could not read ${file.name}.`)
      } finally {
        setParsingLabel('')
      }
    }
  }

  const selectFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files
    if (files && files.length > 0) {
      void processSelectedFiles(Array.from(files))
    }
    event.target.value = ''
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file && isSupportedUploadFile(file)) files.push(file)
      }
    }
    if (files.length > 0) {
      event.preventDefault()
      void processSelectedFiles(files)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    const files = event.dataTransfer?.files
    if (files && files.length > 0) {
      void processSelectedFiles(Array.from(files))
    }
  }

  const submit = () => {
    if ((!text.trim() && attachments.length === 0) || busy || Boolean(parsingLabel)) return
    let promptText = text.trim()
    if (!promptText && attachments.length > 0) {
      const hasPdf = attachments.some((a) => a.kind === 'pdf')
      const hasDoc = attachments.some((a) => a.kind === 'document')
      promptText = hasPdf
        ? 'Summarize and analyze the attached PDF document.'
        : hasDoc
          ? 'Summarize and analyze the attached file.'
          : 'Describe this image.'
    }
    onSend(promptText, attachments)
    setText('')
    setAttachments([])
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
        <AttachmentPreview
          attachments={attachments}
          onOpen={onOpenAttachment}
          onRemove={(id) => setAttachments((prev) => prev.filter((item) => item.id !== id))}
        />
        {parsingLabel && (
          <div className="mb-2 flex items-center gap-2 px-1 text-xs text-gold">
            <span className="size-2 animate-pulse rounded-full bg-gold" />
            <span>{parsingLabel}</span>
          </div>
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
          placeholder="Message Julius"
          className="block max-h-[180px] w-full resize-none bg-transparent px-2 py-1.5 text-[15px] leading-6 text-alabaster caret-gold outline-none placeholder:text-titanium"
        />
        <div className="mt-2 flex items-center justify-between">
          <div ref={attachMenuRef} className="relative flex items-center gap-1">
            <input
              ref={fileInput}
              type="file"
              multiple
              accept="image/*,.pdf,.docx,.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.log,.tex,.py,.js,.ts,.tsx,.jsx,.html,.css,.sql"
              onChange={selectFiles}
              className="hidden"
            />
            <input
              ref={nativeCameraInput}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={selectFiles}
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
                  : 'text-titanium hover:bg-graphite/50 hover:text-alabaster'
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
                    <span>Upload file / PDF</span>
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
                          onClick={() => attachRecentPhoto(item)}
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
                  : 'text-titanium hover:bg-graphite/50 hover:text-alabaster'
              }`}
            >
              <I.MicIcon size={18} />
            </button>
          </div>
          <button
            type="button"
            onClick={busy ? onStop : submit}
            disabled={(!busy && !text.trim() && attachments.length === 0) || Boolean(parsingLabel)}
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
            void fetch(dataUrl)
              .then((r) => r.blob())
              .then((blob) =>
                addParsedAttachment({
                  id: uid(),
                  kind: 'image',
                  name,
                  mimeType: 'image/jpeg',
                  sizeBytes: blob.size,
                  imageDataUrl: dataUrl,
                  blob,
                }),
              )
          }}
          onNativeFallback={() => nativeCameraInput.current?.click()}
          onClose={() => setCameraOpen(false)}
        />
      )}
    </div>
  )
}

function buildDoneSummary(
  searches?: SearchAction[],
  pdfs?: PdfAttachment[],
  steps?: BackendStep[],
  hasThinking?: boolean,
  durationMs?: number,
): string {
  const seconds = durationMs ? Math.max(1, Math.round(durationMs / 1000)) : null
  const suffix = seconds ? ` (${seconds}s)` : ''
  const usedWebSearch = Boolean(searches?.some((s) => s.tool === 'web_search' || !s.tool))
  const usedPdf = Boolean((pdfs && pdfs.length > 0) || searches?.some((s) => s.tool === 'create_pdf'))
  const usedDiagram = Boolean(searches?.some((s) => s.tool === 'create_diagram'))
  const usedImage = Boolean(searches?.some((s) => s.tool === 'generate_image'))
  const checkedData = Boolean(steps?.some((s) => s.phase === 'checking_data'))

  const actions: string[] = []
  if (checkedData) actions.push('Checked data')
  if (usedWebSearch) actions.push('Searched the web')
  if (usedPdf) actions.push('Created PDF')
  if (usedDiagram) actions.push('Created diagram')
  if (usedImage) actions.push('Generated image')

  if (actions.length > 0) {
    if (hasThinking) return `Thought & ${actions.join(', ').toLowerCase()}${suffix}`
    return `${actions.join(' & ')}${suffix}`
  }
  if (hasThinking) return `Thought${seconds ? ` for ${seconds}s` : ''}`
  return `Processed${seconds ? ` in ${seconds}s` : ''}`
}

function ActivityPreview({
  thinkingText,
  searches,
  pdfs,
  steps,
  liveStatusLabel,
  summaryLabelOverride,
  durationMs,
  active,
  open,
  onToggle,
}: {
  thinkingText?: string
  searches?: SearchAction[]
  pdfs?: PdfAttachment[]
  steps?: BackendStep[]
  liveStatusLabel?: string
  summaryLabelOverride?: string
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
  const hasSteps = Boolean(steps && steps.length > 0)
  if (!active && !hasSearches && !hasThinking && !hasSteps) return null

  const activeTool = active ? searches?.find((item) => item.status === 'searching')?.tool : undefined
  const activeToolLabel =
    activeTool === 'create_pdf'
      ? 'Creating PDF…'
      : activeTool === 'create_diagram'
        ? 'Creating diagram…'
        : activeTool === 'generate_image'
          ? 'Generating image…'
          : activeTool === 'web_search'
            ? 'Searching the web…'
            : undefined

  const summaryLabel = active
    ? activeToolLabel || liveStatusLabel || 'Thinking…'
    : summaryLabelOverride || buildDoneSummary(searches, pdfs, steps, hasThinking, durationMs)

  return (
    <div className="rise max-w-xl">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="inline-flex items-center gap-1.5 py-0.5 text-left text-[13px] text-titanium transition hover:text-alabaster"
      >
        {active && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-gold" />}
        <span>{summaryLabel}</span>
        <I.ChevronDown
          size={14}
          className={`shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
        />
      </button>
      {expanded && (
        <div className="mt-2 space-y-2.5 border-l border-titanium/25 pl-3 text-xs leading-relaxed text-titanium">
          {hasSteps && (
            <div className="space-y-1">
              {steps!.map((step, idx) => (
                <div key={`${step.phase}-${idx}`} className="flex items-start gap-2">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-gold/80" />
                  <div className="min-w-0">
                    <span className="font-medium text-alabaster/90">{step.label}</span>
                    {step.detail ? (
                      <span className="ml-1.5 text-titanium/85">— {step.detail}</span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
          {hasSearches && (
            <div className="space-y-2">
              {searches!.map((search, idx) => (
                <div key={`${search.query}-${idx}`} className="space-y-1">
                  <div className="text-titanium/90">
                    {search.tool === 'create_pdf'
                      ? search.status === 'searching'
                        ? `Creating PDF: "${search.query}"…`
                        : `Created PDF: "${search.query}"`
                      : search.tool === 'create_diagram'
                        ? search.status === 'searching'
                          ? `Creating diagram: "${search.query}"…`
                          : `Created diagram: "${search.query}"`
                        : search.tool === 'generate_image'
                          ? search.status === 'searching'
                            ? `Generating image: "${search.query}"…`
                            : `Generated image: "${search.query}"`
                          : search.status === 'searching'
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
          {active && !hasSteps && !hasSearches && !hasThinking && (
            <div className="text-titanium/70">Connecting to backend…</div>
          )}
        </div>
      )}
    </div>
  )
}

function PdfCardItem({ pdf }: { pdf: PdfAttachment }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!pdf.dataUrl) {
      setBlobUrl(null)
      return
    }
    const created = dataUrlToBlobUrl(pdf.dataUrl)
    setBlobUrl(created)
    return () => {
      if (created) URL.revokeObjectURL(created)
    }
  }, [pdf.dataUrl])

  const openHref = blobUrl ?? pdf.url
  const downloadHref = blobUrl ?? (pdf.url.includes('/api/files/') ? `${pdf.url}?download=1` : pdf.url)

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-graphite/70 bg-slate px-4 py-3">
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
          href={openHref}
          target="_blank"
          rel="noreferrer"
          className="rounded-lg border border-graphite/70 bg-void px-3 py-1.5 text-xs font-medium text-alabaster transition hover:bg-graphite"
        >
          Open PDF
        </a>
        <a
          href={downloadHref}
          download={pdf.filename}
          className="rounded-lg bg-gold px-3 py-1.5 text-xs font-bold text-[#18181b] transition hover:brightness-105"
        >
          Download
        </a>
      </div>
    </div>
  )
}

function PdfCardsStrip({ pdfs }: { pdfs?: PdfAttachment[] }) {
  if (!pdfs || pdfs.length === 0) return null
  return (
    <div className="mb-3 space-y-2">
      {pdfs.map((pdf) => (
        <PdfCardItem key={pdf.url} pdf={pdf} />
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
  onOpenViewer,
}: {
  message: Message
  disabled: boolean
  onSaveEdit: (nextText: string) => void
  onOpenViewer: (item: ViewerItem) => void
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

  const imageAttachments =
    message.attachments?.filter((a) => a.kind === 'image') ??
    (message.imageDataUrl || message.imageName
      ? [
          {
            id: message.id,
            kind: 'image' as const,
            name: message.imageName || 'Attached image',
            mimeType: 'image/jpeg',
            sizeBytes: 0,
            imageDataUrl: message.imageDataUrl,
          },
        ]
      : [])
  const docAttachments = message.attachments?.filter((a) => a.kind !== 'image') ?? []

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
      <div className="max-w-[85%] rounded-2xl bg-slate px-4 py-3 text-[15px] leading-6 text-alabaster ring-1 ring-graphite/80">
        {imageAttachments.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            {imageAttachments.map((att) =>
              att.imageDataUrl ? (
                <button
                  key={att.id}
                  type="button"
                  onClick={() =>
                    onOpenViewer({
                      kind: 'image',
                      name: att.name,
                      src: att.imageDataUrl,
                      mediaId: att.id,
                      sizeBytes: att.sizeBytes,
                    })
                  }
                  title={`Open ${att.name}`}
                  className="group/img relative size-24 overflow-hidden rounded-xl border border-graphite/80 bg-graphite transition hover:border-gold"
                >
                  <Image
                    src={att.imageDataUrl}
                    alt={`Attached image: ${att.name}`}
                    fill
                    unoptimized
                    sizes="96px"
                    className="object-cover transition group-hover/img:scale-105"
                  />
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-0 transition group-hover/img:opacity-100">
                    Open
                  </span>
                </button>
              ) : (
                <button
                  key={att.id}
                  type="button"
                  onClick={() =>
                    onOpenViewer({
                      kind: 'image',
                      name: att.name,
                      mediaId: att.id,
                      sizeBytes: att.sizeBytes,
                    })
                  }
                  className="flex items-center gap-2 rounded-xl border border-graphite/80 bg-obsidian px-3 py-2 text-xs font-medium text-alabaster transition hover:border-gold"
                >
                  <I.ImageIcon size={14} className="text-gold" />
                  <span className="max-w-44 truncate">{att.name}</span>
                </button>
              ),
            )}
          </div>
        )}
        {docAttachments.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            {docAttachments.map((att) => (
              <button
                key={att.id}
                type="button"
                onClick={() =>
                  onOpenViewer({
                    kind: att.kind,
                    name: att.name,
                    mediaId: att.id,
                    textContent: att.textContent,
                    pageCount: att.pageCount,
                    sizeBytes: att.sizeBytes,
                  })
                }
                title={`Open ${att.name}`}
                className="flex items-center gap-2.5 rounded-xl border border-graphite/80 bg-obsidian px-3 py-2 text-left text-xs transition hover:border-gold"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-gold/15 text-gold">
                  <I.FileIcon size={15} />
                </span>
                <div className="min-w-0">
                  <span className="block max-w-48 truncate font-medium text-alabaster">
                    {att.name}
                  </span>
                  <span className="block text-[10px] text-titanium">
                    {att.kind === 'pdf' && att.pageCount
                      ? `PDF · ${att.pageCount} ${att.pageCount === 1 ? 'page' : 'pages'}`
                      : 'Document'}
                    {att.sizeBytes ? ` · ${formatBytes(att.sizeBytes)}` : ''} · Tap to open
                  </span>
                </div>
              </button>
            ))}
          </div>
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
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-titanium hover:bg-graphite/50 hover:text-alabaster"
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
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-titanium hover:bg-graphite/50 hover:text-alabaster disabled:opacity-40"
          >
            <I.EditIcon size={12} />
            <span>Edit</span>
          </button>
        </div>
      )}
    </div>
  )
}

function MessageText({
  text,
  onOpenImage,
}: {
  text: string
  onOpenImage?: (src: string, alt: string) => void
}) {
  return <RichMessage text={text} onOpenImage={onOpenImage} />
}

function Actions({ text, onRegenerate }: { text: string; onRegenerate?: () => void }) {
  const [copied, setCopied] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [vote, setVote] = useState<'up' | 'down' | null>(null)
  const speechRunId = useRef(0)
  const pauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const buttonClass =
    'rounded-lg p-1.5 text-titanium transition hover:bg-graphite/50 hover:text-alabaster'

  const stopSpeaking = () => {
    speechRunId.current += 1
    if (pauseTimer.current) {
      clearTimeout(pauseTimer.current)
      pauseTimer.current = null
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
    setSpeaking(false)
  }

  useEffect(() => {
    return () => {
      speechRunId.current += 1
      if (pauseTimer.current) clearTimeout(pauseTimer.current)
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel()
      }
    }
  }, [])

  const toggleSpeak = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    if (speaking) {
      stopSpeaking()
      return
    }

    const chunks = prepareSpeechChunks(text)
    if (chunks.length === 0) return

    const synth = window.speechSynthesis
    const runId = speechRunId.current + 1
    speechRunId.current = runId
    if (pauseTimer.current) {
      clearTimeout(pauseTimer.current)
      pauseTimer.current = null
    }
    synth.cancel()
    setSpeaking(true)

    const startPlayback = () => {
      if (speechRunId.current !== runId) return
      const voice = pickBestVoice(synth.getVoices())
      let idx = 0

      const speakNext = () => {
        if (speechRunId.current !== runId) return
        if (idx >= chunks.length) {
          setSpeaking(false)
          return
        }
        const chunk = chunks[idx++]
        const utterance = new SpeechSynthesisUtterance(chunk.text)
        if (voice) utterance.voice = voice
        utterance.lang = voice?.lang || 'en-US'
        utterance.pitch = 1.0
        utterance.rate = 0.98
        utterance.onend = () => {
          if (speechRunId.current !== runId) return
          if (idx >= chunks.length) {
            setSpeaking(false)
            return
          }
          pauseTimer.current = setTimeout(speakNext, chunk.pauseAfterMs)
        }
        utterance.onerror = () => {
          if (speechRunId.current !== runId) return
          setSpeaking(false)
        }
        synth.speak(utterance)
      }

      speakNext()
    }

    // Small delay after cancel() prevents Chrome/Safari from dropping the first utterance
    if (synth.getVoices().length === 0) {
      let started = false
      const onVoices = () => {
        if (started) return
        started = true
        synth.removeEventListener?.('voiceschanged', onVoices)
        startPlayback()
      }
      synth.addEventListener?.('voiceschanged', onVoices)
      pauseTimer.current = setTimeout(onVoices, 120)
    } else {
      pauseTimer.current = setTimeout(startPlayback, 45)
    }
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

function MediaViewerModal({
  item,
  onClose,
}: {
  item: ViewerItem
  onClose: () => void
}) {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [pdfTab, setPdfTab] = useState<'preview' | 'text'>('preview')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let revokedUrl: string | null = null
    let cancelled = false

    async function resolveSource() {
      if (item.src) {
        if (item.src.startsWith('data:')) {
          const blobUrl = dataUrlToBlobUrl(item.src)
          if (blobUrl) {
            revokedUrl = blobUrl
            setResolvedUrl(blobUrl)
            return
          }
        }
        setResolvedUrl(item.src)
        return
      }
      if (item.mediaId) {
        setLoading(true)
        const blob = await getMediaBlob(item.mediaId)
        if (!cancelled && blob) {
          const blobUrl = URL.createObjectURL(blob)
          revokedUrl = blobUrl
          setResolvedUrl(blobUrl)
        }
        if (!cancelled) setLoading(false)
      }
    }

    setResolvedUrl(null)
    void resolveSource()
    return () => {
      cancelled = true
      if (revokedUrl) URL.revokeObjectURL(revokedUrl)
    }
  }, [item])

  const openUrl = resolvedUrl ?? (item.src && !item.src.startsWith('data:') ? item.src : null)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
    >
      <button
        type="button"
        className="absolute inset-0 cursor-default"
        onClick={onClose}
        aria-label="Close viewer"
      />
      <div className="rise relative flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-graphite/80 bg-slate shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-graphite/70 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-bold text-alabaster sm:text-base">{item.name}</h2>
            {(item.pageCount || item.sizeBytes) && (
              <p className="text-[11px] text-titanium">
                {item.kind === 'pdf' && item.pageCount
                  ? `${item.pageCount} ${item.pageCount === 1 ? 'page' : 'pages'}`
                  : item.kind.toUpperCase()}
                {item.sizeBytes ? ` · ${formatBytes(item.sizeBytes)}` : ''}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {item.kind === 'pdf' && item.textContent && (
              <div className="flex items-center rounded-lg border border-graphite/70 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setPdfTab('preview')}
                  className={`rounded-md px-2 py-1 ${
                    pdfTab === 'preview' ? 'bg-gold font-bold text-[#18181b]' : 'text-titanium'
                  }`}
                >
                  PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPdfTab('text')}
                  className={`rounded-md px-2 py-1 ${
                    pdfTab === 'text' ? 'bg-gold font-bold text-[#18181b]' : 'text-titanium'
                  }`}
                >
                  Text
                </button>
              </div>
            )}
            {openUrl && (
              <>
                <a
                  href={openUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-graphite/70 bg-void px-3 py-1.5 text-xs font-medium text-alabaster transition hover:bg-graphite"
                >
                  Open in tab
                </a>
                <a
                  href={openUrl}
                  download={item.name}
                  className="rounded-lg bg-gold px-3 py-1.5 text-xs font-bold text-[#18181b] transition hover:brightness-105"
                >
                  Download
                </a>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-1.5 text-titanium hover:bg-graphite/50 hover:text-alabaster"
            >
              <I.CloseIcon size={18} />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4">
          {loading ? (
            <div className="grid h-64 place-items-center text-sm text-titanium">Loading file…</div>
          ) : item.kind === 'image' ? (
            openUrl ? (
              <div className="flex items-center justify-center">
                <img
                  src={openUrl}
                  alt={item.name}
                  className="max-h-[74dvh] w-auto max-w-full rounded-xl object-contain"
                />
              </div>
            ) : (
              <div className="grid h-52 place-items-center text-center text-sm text-titanium">
                Image preview is no longer stored in browser cache.
              </div>
            )
          ) : item.kind === 'pdf' ? (
            pdfTab === 'text' && item.textContent ? (
              <pre className="whitespace-pre-wrap break-words rounded-xl bg-obsidian p-4 font-mono text-xs leading-6 text-alabaster">
                {item.textContent}
              </pre>
            ) : openUrl ? (
              <iframe
                title={item.name}
                src={openUrl}
                className="h-[68dvh] w-full rounded-xl border border-graphite/60 bg-white"
              />
            ) : item.textContent ? (
              <pre className="whitespace-pre-wrap break-words rounded-xl bg-obsidian p-4 font-mono text-xs leading-6 text-alabaster">
                {item.textContent}
              </pre>
            ) : (
              <div className="grid h-52 place-items-center text-center text-sm text-titanium">
                PDF preview is unavailable.
              </div>
            )
          ) : (
            <pre className="whitespace-pre-wrap break-words rounded-xl bg-obsidian p-4 font-mono text-xs leading-6 text-alabaster">
              {item.textContent || 'No text content available.'}
            </pre>
          )}
        </div>
      </div>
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
        className={`rise relative w-full rounded-2xl border border-graphite/80 bg-slate p-5 shadow-2xl ${
          large ? 'max-w-5xl' : wide ? 'max-w-2xl' : 'max-w-md'
        }`}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-alabaster">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-titanium hover:bg-graphite/50 hover:text-alabaster"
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
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort>('off')
  const [liveThinking, setLiveThinking] = useState('')
  const [liveSearches, setLiveSearches] = useState<SearchAction[]>([])
  const [livePdfs, setLivePdfs] = useState<PdfAttachment[]>([])
  const [liveSteps, setLiveSteps] = useState<BackendStep[]>([])
  const [liveStatusLabel, setLiveStatusLabel] = useState('')
  const [viewerItem, setViewerItem] = useState<ViewerItem | null>(null)
  const [activityOpen, setActivityOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [collapsed, setCollapsed] = useState(true)
  const [modal, setModal] = useState<'projects' | 'settings' | 'share' | 'rename' | null>(null)
  const [settingsSection, setSettingsSection] = useState<'profile' | 'appearance' | 'data'>(
    'profile',
  )
  const [selectedProject, setSelectedProject] = useState<string | null>(null)
  const [newProjectName, setNewProjectName] = useState('')
  const [showNewProject, setShowNewProject] = useState(false)
  const [targetThread, setTargetThread] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [shareUrl, setShareUrl] = useState('')
  const [theme, setTheme] = useState<'dark' | 'light'>('light')
  const [themeExplicit, setThemeExplicit] = useState(false)
  const [profileName, setProfileName] = useState('Julius user')
  const [nameReady, setNameReady] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [toast, setToast] = useState('')
  const [hydrated, setHydrated] = useState(false)
  const scrollArea = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const aborter = useRef<AbortController | null>(null)

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as Thread[]
      const storedProjects = JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? '[]') as Project[]
      const validThreads = Array.isArray(stored) ? stored : []
      if (Array.isArray(storedProjects)) setProjects(storedProjects)
      const preferences = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '{}') as {
        profileName?: string
        onboarded?: boolean
        theme?: 'dark' | 'light'
        themeExplicit?: boolean
        thinkingEffort?: ThinkingEffort
        model?: string
      }
      if (preferences.onboarded && preferences.profileName?.trim()) {
        setProfileName(preferences.profileName.trim())
        setNameReady(true)
      }
      if (preferences.themeExplicit && (preferences.theme === 'dark' || preferences.theme === 'light')) {
        setTheme(preferences.theme)
        setThemeExplicit(true)
      }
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
        messages: thread.messages.map(({ imageDataUrl: _imageDataUrl, attachments, ...message }) => ({
          ...message,
          ...(attachments && attachments.length > 0
            ? {
                attachments: attachments.map(
                  ({
                    imageDataUrl: _img,
                    scannedPageImages: _pages,
                    pdfBase64: _pdfB64,
                    textSpans: _spans,
                    textContent,
                    ...rest
                  }) => ({
                    ...rest,
                    ...(textContent ? { textContent: textContent.slice(0, 4000) } : {}),
                  }),
                ),
              }
            : {}),
        })),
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
      JSON.stringify({
        profileName,
        onboarded: nameReady,
        theme,
        themeExplicit,
        thinkingEffort,
        model,
      }),
    )
  }, [profileName, nameReady, theme, themeExplicit, thinkingEffort, model, hydrated])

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
    const assistant: Message = { id: uid(), role: 'assistant', text: '' }
    let nextMessages = [...baseMessages, assistant]
    setMessages(nextMessages)
    syncThread(threadId, nextMessages)
    setBusy(true)
    setLiveThinking('')
    setLiveSearches([])
    setLivePdfs([])
    setLiveSteps([])
    setLiveStatusLabel('Preparing request…')
    setActivityOpen(false)
    const startedAt = Date.now()
    const controller = new AbortController()
    aborter.current = controller
    let answer = ''
    let thinkingText = ''
    let searches: SearchAction[] = []
    let pdfs: PdfAttachment[] = []
    let steps: BackendStep[] = []
    type PendingVerify = { pdfIndex: number; actionKind: 'edit_pdf' | 'generate_custom_pdf' }
    let pendingVerify = null as PendingVerify | null
    const assetOverrides = new Map<string, string>()

    const buildPayloadMessages = () => {
      type PayloadMsg = {
        role: 'user' | 'assistant'
        text: string
        imageDataUrl?: string
        imageDataUrls?: string[]
        documents?: Array<{
          name: string
          kind: 'pdf' | 'document'
          pageCount?: number
          sizeBytes?: number
          textContent: string
          pdfBase64?: string
          textSpans?: PdfTextSpan[]
          truncated?: boolean
        }>
      }
      // Find the most recent PDF attachment across the conversation so follow-up edit turns still have its bytes
      let latestPdfMsgIdx = -1
      for (let i = baseMessages.length - 1; i >= 0; i--) {
        if (baseMessages[i].attachments?.some((a) => a.kind === 'pdf' && a.pdfBase64)) {
          latestPdfMsgIdx = i
          break
        }
      }

      const mapped: PayloadMsg[] = baseMessages.map((msg, idx) => {
        const isLatest = idx === baseMessages.length - 1
        const includePdfBytes = idx === latestPdfMsgIdx
        const msgImages: string[] = []
        if (msg.imageDataUrl) msgImages.push(msg.imageDataUrl)
        if (msg.attachments) {
          for (const att of msg.attachments) {
            if (att.imageDataUrl && !msgImages.includes(att.imageDataUrl)) {
              msgImages.push(att.imageDataUrl)
            }
            if (att.scannedPageImages) {
              for (const pg of att.scannedPageImages) {
                if (!msgImages.includes(pg)) msgImages.push(pg)
              }
            }
          }
        }
        const documents = msg.attachments
          ?.filter((att) => att.kind !== 'image' && att.textContent)
          .map((att) => ({
            name: att.name,
            kind: att.kind === 'pdf' ? ('pdf' as const) : ('document' as const),
            pageCount: att.pageCount,
            sizeBytes: att.sizeBytes,
            textContent: att.textContent!,
            ...(includePdfBytes && att.pdfBase64 ? { pdfBase64: att.pdfBase64 } : {}),
            ...(includePdfBytes && att.textSpans ? { textSpans: att.textSpans } : {}),
            truncated: att.truncated,
          }))

        return {
          role: msg.role,
          text: msg.text,
          ...(isLatest && msgImages.length > 0
            ? { imageDataUrl: msgImages[0], imageDataUrls: msgImages.slice(0, 4) }
            : !isLatest && msgImages.length > 0
              ? { imageDataUrl: msgImages[0] }
              : {}),
          ...(documents && documents.length > 0 ? { documents } : {}),
        }
      })

      // Ensure payload stays safely under Vercel's 4.5 MB request body limit
      const serializedSize = () => JSON.stringify(mapped).length
      if (serializedSize() > 3_400_000) {
        for (let i = 0; i < mapped.length - 1; i++) {
          if (mapped[i].imageDataUrl || mapped[i].imageDataUrls) {
            delete mapped[i].imageDataUrl
            delete mapped[i].imageDataUrls
            if (serializedSize() <= 3_400_000) break
          }
        }
      }
      return mapped
    }

    const rewriteAssetLinks = (input: string) => {
      let out = input
      for (const [remotePath, localBlob] of assetOverrides.entries()) {
        if (out.includes(remotePath)) out = out.split(remotePath).join(localBlob)
      }
      return out
    }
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

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tone: 'Balanced',
          model,
          reasoningEffort: thinkingEffort,
          memoryContext,
          messages: buildPayloadMessages(),
        }),
        signal: controller.signal,
      })
      if (!response.ok || !response.body) {
        const rawErr = await response.text().catch(() => '')
        let parsedErr: string | undefined
        try {
          parsedErr = (JSON.parse(rawErr) as { error?: string }).error
        } catch {
          // Non-JSON proxy/platform error
        }
        if (response.status === 413) {
          throw new Error('Attached files are too large for one request. Try fewer images or a smaller chat.')
        }
        throw new Error(parsedErr || rawErr.slice(0, 160) || 'Julius could not answer. Please try again.')
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      const flushLive = () => {
        setMessages([
          ...baseMessages,
          {
            ...assistant,
            text: rewriteAssetLinks(answer),
          },
        ])
      }

      const processClientLine = (line: string) => {
        const trimmed = line.trim()
        if (!trimmed) return
        let event: {
          type?: string
          text?: string
          phase?: string
          label?: string
          detail?: string
          tool?: string
          query?: string
          results?: SearchHit[]
          url?: string
          filename?: string
          title?: string
          pageCount?: number
          dataUrl?: string
          actionKind?: 'edit_pdf' | 'generate_custom_pdf'
          requiresVisualCheck?: boolean
          error?: string
        }
        try {
          event = JSON.parse(trimmed)
        } catch {
          return
        }
        if (event.type === 'ping') {
          return
        } else if (event.type === 'status' && event.label) {
          setLiveStatusLabel(event.label)
          const nextStep: BackendStep = {
            phase: event.phase || 'status',
            label: event.label,
            detail: event.detail,
          }
          const lastStep = steps[steps.length - 1]
          if (
            lastStep &&
            lastStep.phase === nextStep.phase &&
            lastStep.label === nextStep.label
          ) {
            steps = [...steps.slice(0, -1), nextStep]
          } else {
            steps = [...steps, nextStep]
          }
          setLiveSteps(steps)
        } else if (event.type === 'file_asset' && event.url && event.dataUrl) {
          const blob = dataUrlToBlobUrl(event.dataUrl)
          if (blob) assetOverrides.set(event.url, blob)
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
          const mappedResults = (event.results ?? []).map((r) => ({
            ...r,
            url: assetOverrides.get(r.url) ?? r.url,
            imageUrl: r.imageUrl ? (assetOverrides.get(r.imageUrl) ?? r.imageUrl) : undefined,
          }))
          const idx = searches.findIndex(
            (item) => item.query === event.query && item.status === 'searching',
          )
          if (idx >= 0) {
            searches = searches.map((item, i) =>
              i === idx ? { ...item, status: 'done', results: mappedResults } : item,
            )
          } else {
            searches = [
              ...searches,
              { query: event.query, tool: event.tool, status: 'done', results: mappedResults },
            ]
          }
          setLiveSearches(searches)
        } else if (event.type === 'pdf_file' && event.url && event.filename) {
          const nextPdf: PdfAttachment = {
            url: event.url,
            filename: event.filename,
            title: event.title || event.filename,
            pageCount: event.pageCount ?? 1,
            dataUrl:
              typeof event.dataUrl === 'string' && event.dataUrl.length <= 4_500_000
                ? event.dataUrl
                : undefined,
          }
          pdfs = [...pdfs, nextPdf]
          setLivePdfs(pdfs)
          if (event.requiresVisualCheck && nextPdf.dataUrl) {
            pendingVerify = {
              pdfIndex: pdfs.length - 1,
              actionKind: event.actionKind ?? 'edit_pdf',
            }
          }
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
      if (!answer.trim()) throw new Error('The model returned an empty response. Please retry.')

      // Automatic closed-loop Visual PDF Verification & Auto-Fix pass
      const verifyTarget = pendingVerify
      if (verifyTarget && !controller.signal.aborted) {
        const latestPdfAtt = [...baseMessages]
          .reverse()
          .flatMap((m) => m.attachments ?? [])
          .find((a) => a.kind === 'pdf' && a.pdfBase64)
        const lastUserText =
          [...baseMessages].reverse().find((m) => m.role === 'user')?.text ?? ''

        for (let vAttempt = 0; vAttempt < 2; vAttempt++) {
          const targetPdf = pdfs[verifyTarget.pdfIndex]
          if (!targetPdf?.dataUrl) break

          setLiveStatusLabel('Verifying PDF visually…')
          steps = [
            ...steps,
            {
              phase: 'verify_pdf',
              label: `Verifying PDF visually${vAttempt > 0 ? ' (re-check)' : ''}…`,
              detail: `Inspecting rendered pages of ${targetPdf.filename}`,
            },
          ]
          setLiveSteps(steps)

          const renderedPages = await renderPdfDataUrlToImages(targetPdf.dataUrl, 4)
          if (renderedPages.length === 0) break

          const verifyRes = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              verifyPdf: {
                originalRequest: lastUserText,
                actionKind: verifyTarget.actionKind,
                renderedPages,
                pdfBase64: latestPdfAtt?.pdfBase64,
                textSpans: latestPdfAtt?.textSpans,
                filename: targetPdf.filename,
              },
            }),
            signal: controller.signal,
          })
          if (!verifyRes.ok) break
          const verifyData = (await verifyRes.json()) as {
            passed?: boolean
            summary?: string
            fixedPdf?: PdfAttachment & { actionKind?: 'edit_pdf' | 'generate_custom_pdf' }
          }

          if (!verifyData.passed && verifyData.fixedPdf?.dataUrl) {
            pdfs = pdfs.map((item, idx) =>
              idx === verifyTarget.pdfIndex ? verifyData.fixedPdf! : item,
            )
            setLivePdfs(pdfs)
            steps = [
              ...steps,
              {
                phase: 'verify_fix',
                label: 'Refined PDF alignment…',
                detail: verifyData.summary || 'Applied visual corrections',
              },
            ]
            setLiveSteps(steps)
            continue
          }

          steps = [
            ...steps,
            {
              phase: 'verify_done',
              label: 'Visual check passed',
              detail: verifyData.summary || `Verified ${renderedPages.length} pages`,
            },
          ]
          setLiveSteps(steps)
          break
        }
      }

      const durationMs = Date.now() - startedAt
      const hasActivity = Boolean(
        thinkingText.trim() || searches.length > 0 || pdfs.length > 0 || steps.length > 0,
      )
      const summaryLabel = buildDoneSummary(
        searches,
        pdfs,
        steps,
        Boolean(thinkingText.trim()),
        durationMs,
      )
      nextMessages = [
        ...baseMessages,
        {
          ...assistant,
          text: rewriteAssetLinks(answer),
          activity: hasActivity
            ? {
                thinkingText: thinkingText.trim() || undefined,
                searches: searches.length > 0 ? searches : undefined,
                pdfs: pdfs.length > 0 ? pdfs : undefined,
                steps: steps.length > 0 ? steps : undefined,
                summaryLabel,
                durationMs,
              }
            : undefined,
        },
      ]
      setMessages(nextMessages)
      syncThread(threadId, nextMessages)
      void fetch('/api/title', {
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
        const hasActivity = Boolean(
          thinkingText.trim() || searches.length > 0 || pdfs.length > 0 || steps.length > 0,
        )
        const summaryLabel = buildDoneSummary(
          searches,
          pdfs,
          steps,
          Boolean(thinkingText.trim()),
          durationMs,
        )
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
                  steps: steps.length > 0 ? steps : undefined,
                  summaryLabel,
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
      setLiveSteps([])
      setLiveStatusLabel('')
      aborter.current = null
    }
  }

  const openParsedAttachment = (att: ParsedAttachment) => {
    setViewerItem({
      kind: att.kind,
      name: att.name,
      src: att.imageDataUrl ?? URL.createObjectURL(att.blob),
      textContent: att.textContent,
      pageCount: att.pageCount,
      sizeBytes: att.sizeBytes,
    })
  }

  const send = (text: string, incomingAttachments: ParsedAttachment[] = []) => {
    stickToBottom.current = true
    setShowScrollBottom(false)
    for (const att of incomingAttachments) {
      if (att.blob && att.blob.size > 0) {
        void saveMediaBlob(att.id, att.blob)
      }
    }
    const primaryImage = incomingAttachments.find((a) => a.kind === 'image')
    const messageAttachments: MessageAttachment[] = incomingAttachments.map(
      ({ blob: _blob, ...rest }) => rest,
    )
    const userMessage: Message = {
      id: uid(),
      role: 'user',
      text,
      imageDataUrl: primaryImage?.imageDataUrl,
      imageName: incomingAttachments[0]?.name,
      attachments: messageAttachments.length > 0 ? messageAttachments : undefined,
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

  const submitName = () => {
    const clean = nameDraft.trim().slice(0, 48)
    if (!clean) return
    setProfileName(clean)
    setNameReady(true)
  }

  if (!hydrated) {
    return <div data-theme={theme} className="h-dvh bg-obsidian" />
  }

  if (!nameReady) {
    return (
      <div
        data-theme={theme}
        className="flex h-dvh w-full items-center justify-center bg-obsidian px-5"
      >
        <div className="rise flex w-full max-w-sm flex-col items-center">
          <div className="relative mb-8 flex w-full items-center justify-center">
            <div className="absolute -inset-12 -z-10 rounded-full bg-gold/8 blur-3xl" />
            <JuliusBrand large />
          </div>
          <form
            className="w-full rounded-2xl border border-graphite/80 bg-slate p-6 shadow-2xl"
            onSubmit={(event) => {
              event.preventDefault()
              submitName()
            }}
          >
            <label htmlFor="welcome-name" className="block text-center text-sm font-bold text-alabaster">
              Enter your name to get started
            </label>
            <input
              id="welcome-name"
              autoFocus
              value={nameDraft}
              maxLength={48}
              onChange={(event) => setNameDraft(event.target.value)}
              placeholder="Your name"
              className="mt-4 w-full rounded-xl border border-graphite/80 bg-obsidian px-3.5 py-2.5 text-center text-sm text-alabaster caret-gold outline-none transition placeholder:text-titanium focus:border-gold"
            />
            <button
              type="submit"
              disabled={!nameDraft.trim()}
              className="mt-4 w-full rounded-xl bg-gold py-2.5 text-sm font-bold text-[#18181b] transition hover:brightness-110 disabled:opacity-40"
            >
              Continue
            </button>
          </form>
        </div>
      </div>
    )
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
        className={`h-full shrink-0 overflow-hidden border-r border-graphite/60 bg-obsidian transition-[width] duration-300 max-lg:absolute max-lg:z-30 ${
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
              className="absolute right-1 rounded-lg p-1.5 text-titanium hover:bg-graphite/50 hover:text-alabaster"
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
          <div className="mt-6 min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="px-3 pb-2 text-xs font-semibold uppercase tracking-[0.12em] text-titanium/70">
              Recent
            </div>
            {threads.length ? (
              threads.map((thread) => (
                <ThreadMenu
                  key={thread.id}
                  thread={thread}
                  projects={projects}
                  active={currentThread === thread.id}
                  onOpen={() => openThread(thread)}
                  onRename={() => openRename(thread)}
                  onShare={() => openShare(thread)}
                  onAssign={(projectId) => assignThread(thread.id, projectId)}
                  onDelete={() => deleteThread(thread.id)}
                />
              ))
            ) : (
              <p className="px-3 py-2 text-sm leading-5 text-titanium/70">
                Your chats will appear here.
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
            className="flex w-full items-center gap-2.5 border-t border-graphite/70 px-2 pt-3 text-left transition hover:opacity-90"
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
                className="rounded-lg p-1.5 text-titanium hover:bg-graphite/50 hover:text-alabaster"
              >
                <I.SidebarIcon size={18} />
              </button>
            )}
            <ModelSelector
              model={model}
              effort={thinkingEffort}
              onModelChange={setModel}
              onEffortChange={setThinkingEffort}
            />
          </div>
          {!home && (
            <button
              type="button"
              onClick={() => openShare()}
              className="flex items-center gap-2 rounded-full border border-graphite/80 bg-slate/80 px-4 py-1.5 text-[13px] text-alabaster transition hover:bg-graphite"
            >
              <I.ShareIcon size={14} /> Share
            </button>
          )}
        </header>

        {home ? (
          <section className="flex flex-1 flex-col items-center justify-center px-5 pb-16">
            <div className="rise flex w-full max-w-[740px] flex-col items-center">
              <div className="relative mb-8 flex w-full items-center justify-center">
                <div className="absolute -inset-12 -z-10 rounded-full bg-gold/8 blur-3xl" />
                <JuliusBrand large />
              </div>
              <div className="w-full">
                <Composer
                  busy={busy}
                  onSend={send}
                  onStop={() => aborter.current?.abort()}
                  onOpenAttachment={openParsedAttachment}
                />
              </div>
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
                      onOpenViewer={setViewerItem}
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
                              pdfs={livePdfs}
                              steps={liveSteps}
                              liveStatusLabel={liveStatusLabel}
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
                                pdfs={message.activity.pdfs}
                                steps={message.activity.steps}
                                summaryLabelOverride={message.activity.summaryLabel}
                                durationMs={message.activity.durationMs}
                              />
                            </div>
                            <ResearchImagesStrip searches={message.activity.searches} />
                            <PdfCardsStrip pdfs={message.activity.pdfs} />
                          </>
                        )
                      )}
                      {message.text ? (
                        <MessageText
                          text={message.text}
                          onOpenImage={(src, alt) =>
                            setViewerItem({ kind: 'image', name: alt, src })
                          }
                        />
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
                <Composer
                  busy={busy}
                  onSend={send}
                  onStop={() => aborter.current?.abort()}
                  onOpenAttachment={openParsedAttachment}
                />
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
          <div className="mt-5 grid max-h-[75dvh] gap-5 overflow-y-auto sm:h-[min(70vh,620px)] sm:grid-cols-[220px_1fr] sm:overflow-hidden">
            <aside className="flex flex-col border-graphite/70 sm:border-r sm:pr-4">
              <nav className="space-y-1" aria-label="Project tabs">
                <button
                  type="button"
                  onClick={() => setSelectedProject(null)}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${
                    selectedProject === null
                      ? 'bg-graphite font-bold text-alabaster'
                      : 'text-titanium hover:bg-graphite/50 hover:text-alabaster'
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
                        : 'text-titanium hover:bg-graphite/50 hover:text-alabaster'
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
                    className="w-full rounded-lg border border-graphite/80 bg-obsidian px-3 py-2 text-sm text-alabaster outline-none focus:border-gold/60"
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
                      className="rounded-lg border border-graphite/80 px-3 py-2 text-xs text-titanium hover:text-alabaster"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowNewProject(true)}
                  className="mt-auto flex items-center justify-center gap-2 rounded-lg border border-graphite/80 px-3 py-2 text-sm font-bold text-alabaster transition hover:border-gold/40 hover:bg-graphite/50"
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
                            className="rounded-xl border border-graphite/70 bg-obsidian p-5 text-center transition hover:border-gold/35 hover:bg-graphite/30"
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
                    <div className="mt-8 rounded-xl border border-dashed border-graphite bg-obsidian px-5 py-16 text-center">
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
                                className="rounded-xl border border-graphite/70 bg-obsidian p-4"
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
                                    className="rounded-lg p-2 text-titanium hover:bg-graphite/50 hover:text-alabaster"
                                  >
                                    <I.CloseIcon size={15} />
                                  </button>
                                </div>
                                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-graphite/60 pt-3">
                                  <span className="text-[11px] text-titanium">
                                    {thread.messages.length}{' '}
                                    {thread.messages.length === 1 ? 'message' : 'messages'}
                                  </span>
                                  {sourceMessages.map((message) => (
                                    <span
                                      key={message.id}
                                      className="flex max-w-48 items-center gap-1.5 rounded-md bg-graphite/50 px-2 py-1 text-[11px] text-titanium"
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
                        <div className="mt-8 rounded-xl border border-dashed border-graphite bg-obsidian px-5 py-10 text-center">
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
          <div className="mt-5 rounded-xl border border-graphite/70 bg-obsidian p-4">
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
              className="min-w-0 flex-1 rounded-lg border border-graphite/80 bg-obsidian px-3 py-2.5 font-mono text-xs text-alabaster outline-none focus:border-gold/60"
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
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-graphite/80 py-2.5 text-sm font-bold text-alabaster transition hover:bg-graphite/50"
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
              className="mt-1.5 w-full rounded-lg border border-graphite/80 bg-obsidian px-3 py-2.5 text-sm text-alabaster outline-none focus:border-gold/60"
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
                      : 'text-titanium hover:bg-graphite/50 hover:text-alabaster'
                  }`}
                >
                  <Icon size={16} />
                  {label}
                </button>
              ))}
            </nav>
            <div className="min-h-[260px] border-graphite/70 sm:border-l sm:pl-5">
              {settingsSection === 'profile' && (
                <section>
                  <h3 className="font-bold text-alabaster">Your profile</h3>
                  <p className="mt-1 text-sm text-titanium">
                    This name and avatar are shown in your Julius workspace.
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
                        className="mt-1.5 w-full rounded-lg border border-graphite/80 bg-obsidian px-3 py-2.5 text-sm text-alabaster outline-none transition focus:border-gold/60"
                      />
                    </div>
                  </div>
                  <div className="mt-5 rounded-xl border border-graphite/70 bg-obsidian p-4">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <p className="text-sm font-bold text-alabaster">Julius Pro</p>
                        <p className="mt-0.5 text-xs text-titanium">Your current plan</p>
                      </div>
                      <span className="font-display rounded-full bg-crimson px-2.5 py-1 text-[11px] tracking-[0.12em] text-white">
                        Pro
                      </span>
                    </div>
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
                        onClick={() => {
                          setTheme(option)
                          setThemeExplicit(true)
                        }}
                        className={`rounded-xl border p-4 text-left transition ${
                          theme === option
                            ? 'border-gold bg-gold/10'
                            : 'border-graphite/80 bg-obsidian hover:border-gold/40'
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
                <section>
                  <h3 className="font-bold text-alabaster">Data controls</h3>
                  <p className="mt-1 text-sm text-titanium">
                    Conversations are stored only in this browser on this device.
                  </p>
                  <div className="mt-5 flex items-center justify-between gap-4 rounded-xl border border-graphite/70 bg-obsidian p-4">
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
                        void clearAllMediaBlobs()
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
      {viewerItem && (
        <MediaViewerModal item={viewerItem} onClose={() => setViewerItem(null)} />
      )}
      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-alabaster px-4 py-2 text-sm text-obsidian shadow-xl">
          {toast}
        </div>
      )}
    </div>
  )
}
