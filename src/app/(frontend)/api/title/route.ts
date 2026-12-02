import 'server-only'
import { CORS_HEADERS, corsPreflight } from '@/lib/cors'

const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions'
const TITLE_MODEL = 'nvidia/nemotron-3.5-bolt-e4b'

export async function OPTIONS() {
  return corsPreflight()
}

export const maxDuration = 30
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const apiKey = process.env.NVIDIA_API_KEY
  if (!apiKey) return Response.json({ title: '' }, { headers: CORS_HEADERS })

  try {
    const body = (await request.json()) as {
      messages?: Array<{ role?: string; text?: string }>
    }
    const snippet = (body.messages ?? [])
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'User' : 'Julius'}: ${(m.text ?? '').slice(0, 200)}`)
      .join('\n')
    if (!snippet) return Response.json({ title: '' }, { headers: CORS_HEADERS })

    const res = await fetch(NVIDIA_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: TITLE_MODEL,
        messages: [
          {
            role: 'system',
            content:
              'Summarize the overall conversation into a concise 2 to 5 word title. Return ONLY the title text, with no quotes, punctuation, or explanation.',
          },
          { role: 'user', content: snippet },
        ],
        max_tokens: 20,
        temperature: 0.2,
        stream: false,
      }),
      signal: AbortSignal.timeout(8000),
    })

    if (!res.ok) return Response.json({ title: '' }, { headers: CORS_HEADERS })
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const title = (data.choices?.[0]?.message?.content ?? '')
      .replace(/^["'\s]+|["'\s.]+$/g, '')
      .slice(0, 48)
    return Response.json({ title }, { headers: CORS_HEADERS })
  } catch {
    return Response.json({ title: '' }, { headers: CORS_HEADERS })
  }
}
