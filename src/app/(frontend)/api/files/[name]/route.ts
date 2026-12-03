import fs from 'fs/promises'
import { CORS_HEADERS, corsPreflight } from '@/lib/cors'
import { getStoredFilePath, isSafeFilename } from '@/lib/generated-files'

export async function OPTIONS() {
  return corsPreflight()
}

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ name: string }> },
) {
  const { name } = await context.params
  if (!isSafeFilename(name)) {
    return new Response('Invalid filename', { status: 400, headers: CORS_HEADERS })
  }

  try {
    const data = await fs.readFile(getStoredFilePath(name))
    const lower = name.toLowerCase()
    const contentType = lower.endsWith('.pdf')
      ? 'application/pdf'
      : lower.endsWith('.svg')
        ? 'image/svg+xml'
        : lower.endsWith('.webp')
          ? 'image/webp'
          : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
            ? 'image/jpeg'
            : 'image/png'

    const url = new URL(request.url)
    const download = url.searchParams.get('download') === '1'
    const safeDispName = encodeURIComponent(name)
    const disposition = download
      ? `attachment; filename="${name}"; filename*=UTF-8''${safeDispName}`
      : `inline; filename="${name}"; filename*=UTF-8''${safeDispName}`

    return new Response(data, {
      headers: {
        ...CORS_HEADERS,
        'Content-Type': contentType,
        'Content-Length': String(data.byteLength),
        'Content-Disposition': disposition,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    })
  } catch {
    return new Response('Not found', { status: 404, headers: CORS_HEADERS })
  }
}
