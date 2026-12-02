import { spawnSync } from 'node:child_process'

const isFigmaMake = Boolean(
  process.env.FIGMA ||
    process.env.FIGMA_EID ||
    process.env.FIGMA_CONTENT_API_CONTENT_SYSTEM_ID,
)

const command = isFigmaMake ? 'payload' : 'next'
const args = ['build']

console.log(`[julius-build] Running "${command} build" (${isFigmaMake ? 'Figma Make' : 'Standalone Next.js'} mode)`)

const result = spawnSync('npx', [command, ...args], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--no-deprecation'].filter(Boolean).join(' '),
  },
})

process.exit(result.status ?? 1)
