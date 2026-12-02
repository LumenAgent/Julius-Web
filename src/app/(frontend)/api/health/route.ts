import { CORS_HEADERS, corsPreflight } from '@/lib/cors'

export async function OPTIONS() {
  return corsPreflight()
}

export async function GET() {
  return Response.json(
    {
      ok: true,
      service: 'julius-web',
      aiConfigured: Boolean(process.env.NVIDIA_API_KEY),
      models: [
        'nemotron-3.5-lightning',
        'mistral-large-4',
        'nemotron-3.5-super-vl',
        'kimi-k3.1-pro',
        'nemotron-3-nano-omni',
      ],
    },
    {
      headers: {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store',
      },
    },
  )
}
