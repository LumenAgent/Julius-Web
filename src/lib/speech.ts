export type SpeechChunk = {
  text: string
  pauseAfterMs: number
}

const GREEK_AND_SYMBOLS: Array<[RegExp, string]> = [
  [/\\alpha\b/g, 'alpha'],
  [/\\beta\b/g, 'beta'],
  [/\\gamma\b/g, 'gamma'],
  [/\\delta\b/g, 'delta'],
  [/\\epsilon\b/g, 'epsilon'],
  [/\\theta\b/g, 'theta'],
  [/\\lambda\b/g, 'lambda'],
  [/\\mu\b/g, 'mu'],
  [/\\pi\b/g, 'pi'],
  [/\\sigma\b/g, 'sigma'],
  [/\\omega\b/g, 'omega'],
  [/\\phi\b/g, 'phi'],
  [/\\psi\b/g, 'psi'],
  [/\\Delta\b/g, 'delta'],
  [/\\Sigma\b/g, 'sum'],
  [/\\Omega\b/g, 'omega'],
  [/\\infty\b/g, 'infinity'],
  [/\\partial\b/g, 'partial'],
  [/\\nabla\b/g, 'nabla'],
  [/\\cdot\b/g, ' times '],
  [/\\times\b/g, ' times '],
  [/\\div\b/g, ' divided by '],
  [/\\pm\b/g, ' plus or minus '],
  [/\\leq\b/g, ' less than or equal to '],
  [/\\geq\b/g, ' greater than or equal to '],
  [/\\neq\b/g, ' not equal to '],
  [/\\approx\b/g, ' approximately '],
  [/\\to\b|\\rightarrow\b/g, ' approaches '],
  [/\\in\b/g, ' in '],
  [/\\sum\b/g, 'sum of '],
  [/\\int\b/g, 'integral of '],
  [/\\sin\b/g, 'sine '],
  [/\\cos\b/g, 'cosine '],
  [/\\tan\b/g, 'tangent '],
  [/\\log\b/g, 'log '],
  [/\\ln\b/g, 'natural log '],
]

function latexToSpoken(expr: string): string {
  let out = expr
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1 over $2')
    .replace(/\\sqrt\{([^{}]+)\}/g, 'square root of $1')
    .replace(/\^2\b/g, ' squared')
    .replace(/\^3\b/g, ' cubed')
    .replace(/\^\{([^{}]+)\}/g, ' to the power of $1')
    .replace(/_\{([^{}]+)\}/g, ' sub $1')
    .replace(/\\(?:text|mathrm|mathbf|boldsymbol|mathbb)\{([^{}]+)\}/g, '$1')

  for (const [pattern, replacement] of GREEK_AND_SYMBOLS) {
    out = out.replace(pattern, replacement)
  }

  return out
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanLineForSpeech(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner: string) => ` ${latexToSpoken(inner)} `)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => ` ${latexToSpoken(inner)} `)
    .replace(/\$([^$\n]+?)\$/g, (_m, inner: string) => ` ${latexToSpoken(inner)} `)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, inner: string) => ` ${latexToSpoken(inner)} `)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s+/, '')
    .replace(/^[-*•]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/[|━─═┄┅┈┉_~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitLongSentence(sentence: string, maxLen = 175): string[] {
  if (sentence.length <= maxLen) return [sentence]
  const parts: string[] = []
  let remaining = sentence
  while (remaining.length > maxLen) {
    let splitIdx = -1
    for (const sep of ['; ', ': ', ', ', ' — ', ' - ', ' ']) {
      const idx = remaining.lastIndexOf(sep, maxLen)
      if (idx > 40) {
        splitIdx = idx + sep.length
        break
      }
    }
    if (splitIdx <= 0) splitIdx = maxLen
    parts.push(remaining.slice(0, splitIdx).trim())
    remaining = remaining.slice(splitIdx).trim()
  }
  if (remaining) parts.push(remaining)
  return parts
}

export function prepareSpeechChunks(markdown: string): SpeechChunk[] {
  const withoutBlocks = markdown
    .replace(/```(?:chart|plot|mermaid|artifact-html|html|svg)?[\s\S]*?```/g, ' ')
    .replace(/^\s*\|[\s:|-]+\|\s*$/gm, ' ')

  const rawLines = withoutBlocks.split('\n')
  const chunks: SpeechChunk[] = []

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (!trimmed || /^---+$/.test(trimmed)) continue

    const isHeading = /^#{1,6}\s+/.test(trimmed)
    const isList = /^([-*•]|\d+\.)\s+/.test(trimmed)
    const cleaned = cleanLineForSpeech(trimmed)
    if (!cleaned) continue

    const sentences = cleaned.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [cleaned]
    const cleanSentences = sentences.map((s) => s.trim()).filter(Boolean)

    cleanSentences.forEach((sentence, sIdx) => {
      const subParts = splitLongSentence(sentence)
      subParts.forEach((part, pIdx) => {
        const isLastOfLine = sIdx === cleanSentences.length - 1 && pIdx === subParts.length - 1
        const pauseAfterMs = isLastOfLine
          ? isHeading
            ? 320
            : isList
              ? 180
              : 240
          : pIdx === subParts.length - 1
            ? 95
            : 40
        chunks.push({ text: part, pauseAfterMs })
      })
    })
  }

  return chunks
}

export function pickBestVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!voices.length) return null

  const scoreVoice = (v: SpeechSynthesisVoice): number => {
    const name = v.name.toLowerCase()
    const lang = v.lang.toLowerCase()
    let score = 0

    if (lang === 'en-us' || lang === 'en-gb') score += 40
    else if (lang.startsWith('en')) score += 25
    else score -= 50

    if (/natural|neural|online/.test(name)) score += 60
    if (/premium/.test(name)) score += 50
    if (/enhanced/.test(name)) score += 40
    if (/google us english|google uk english/.test(name)) score += 35
    if (/\b(ava|zoe|aria|jenny|samantha|serena|allison|victoria|karen|moira|tessa|daniel)\b/.test(name)) {
      score += 22
    }
    if (!v.localService) score += 8
    if (/espeak|albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|fred|good news|hysterical|junior|kathy|organ|princess|ralph|trinoids|whisper|zarvox/.test(name)) {
      score -= 80
    }
    return score
  }

  const sorted = [...voices].sort((a, b) => scoreVoice(b) - scoreVoice(a))
  return sorted[0] ?? null
}
