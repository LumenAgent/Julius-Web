import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const stage = path.join(root, '.pages-build')
const outTarget = path.join(root, 'out')

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? (process.env.GITHUB_PAGES === '1' ? '/Julius-Web' : '')).replace(
  /\/+$/,
  '',
)

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) return
  const stat = fs.statSync(src)
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry))
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
  }
}

try {
  fs.rmSync(stage, { recursive: true, force: true })
  fs.rmSync(outTarget, { recursive: true, force: true })
  fs.mkdirSync(stage, { recursive: true })

  for (const file of ['package.json', 'tsconfig.json', 'postcss.config.mjs']) {
    if (fs.existsSync(path.join(root, file))) {
      fs.copyFileSync(path.join(root, file), path.join(stage, file))
    }
  }

  copyRecursive(path.join(root, '.figma/make/site.json'), path.join(stage, '.figma/make/site.json'))
  copyRecursive(path.join(root, 'public'), path.join(stage, 'public'))
  copyRecursive(path.join(root, 'src'), path.join(stage, 'src'))

  // Strip server-only Payload, Figma asset route, and API routes from the temporary static staging copy.
  for (const rel of [
    'src/app/(payload)',
    'src/app/(frontend)/.figma',
    'src/app/(frontend)/api',
    'src/payload.config.ts',
    'src/collections',
    'src/lib/payload.ts',
    'src/payload-types.ts',
    'src/lib/generated-files.ts',
    'src/lib/cors.ts',
  ]) {
    fs.rmSync(path.join(stage, rel), { recursive: true, force: true })
  }

  const staticConfig = `import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

const nextConfig: NextConfig = {
  output: 'export',
  trailingSlash: true,
  ${basePath ? `basePath: ${JSON.stringify(basePath)},\n  assetPrefix: ${JSON.stringify(basePath)},` : ''}
  images: {
    unoptimized: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  turbopack: {
    root: path.resolve(dirname),
  },
}

export default nextConfig
`
  fs.writeFileSync(path.join(stage, 'next.config.ts'), staticConfig)

  const nodeModulesLink = path.join(stage, 'node_modules')
  if (fs.existsSync(path.join(root, 'node_modules'))) {
    fs.symlinkSync(path.join(root, 'node_modules'), nodeModulesLink, 'dir')
  }

  const nextBin = path.join(root, 'node_modules', '.bin', 'next')
  const res = spawnSync(nextBin, ['build', '--webpack'], {
    cwd: stage,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      NEXT_PUBLIC_STATIC_EXPORT: '1',
      NEXT_PUBLIC_BASE_PATH: basePath,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--no-deprecation'].filter(Boolean).join(' '),
    },
  })

  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }

  copyRecursive(path.join(stage, 'out'), outTarget)
  fs.writeFileSync(path.join(outTarget, '.nojekyll'), '')
  console.log(`[julius-pages] Static export ready in ./out (basePath: "${basePath || '/'}")`)
} finally {
  fs.rmSync(stage, { recursive: true, force: true })
}
