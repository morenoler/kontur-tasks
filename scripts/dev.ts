import { spawn, type ChildProcess } from 'node:child_process'
import { createServer as createVite } from 'vite'
import { readConfig } from '../packages/adapters/src/config.js'
const config = readConfig()
if (!config.local) throw new Error('Use built services in staging and production')
const origin = new URL(config.WEB_ORIGIN)
const target = 'http://' + config.API_HOST + ':' + config.API_PORT
const vite = await createVite({
  configFile: 'apps/web/vite.config.ts',
  server: {
    host: origin.hostname,
    port: Number(origin.port),
    strictPort: true,
    proxy: { '/api': { target, changeOrigin: false }, '/health': { target, changeOrigin: false } },
  },
})
const children: ChildProcess[] = []
let stopping = false
async function stop(code: number) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const proc of children) if (proc.exitCode === null) proc.kill('SIGTERM')
  await vite.close()
}
for (const name of ['api', 'worker']) {
  const proc = spawn(process.execPath, ['--import', 'tsx', 'apps/' + name + '/src/main.ts'], {
    windowsHide: true,
    stdio: 'inherit',
  })
  children.push(proc)
  proc.on('error', () => void stop(1))
  proc.on('exit', (code) => void stop(code ?? 1))
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void stop(0))
try {
  await vite.listen()
  vite.printUrls()
} catch (error) {
  await stop(1)
  throw error
}
