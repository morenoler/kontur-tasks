import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Run } from './driver.js'
import type { Input } from './profile.js'

export interface Generator {
  revision: string | null
  node: string
  platform: string
  cpus: number
  ram_bytes: number
  dirty: boolean | null
}

export function checkAlias(alias: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,126}$/.test(alias)) throw Error('Expected a configured SSH host alias')
}
export function sshArguments(alias: string, url: string) {
  checkAlias(alias)
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error('Expected a loopback port')
  const port = Number(new URL(url).port)
  if (port <= 1023 || port > 65535) throw Error('Invalid server port')
  // No user-supplied text in the remote command. Both ends of the tunnel
  // address only the ephemeral HTTP listener, never PostgreSQL or storage.
  return [
    '-T',
    '-a',
    '-x',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ConnectTimeout=15',
    '-R',
    '127.0.0.1:' + port + ':127.0.0.1:' + port,
    alias,
    'cd kontur-tasks && node --import tsx tests/load/generator.ts',
  ]
}

export function drive(input: Input, signal: AbortSignal, revision: string | null, alias?: string) {
  const runner = alias
    ? spawn('ssh', sshArguments(alias, input.url), {
        windowsHide: true,
        signal,
        stdio: ['pipe', 'pipe', 'inherit'],
      })
    : spawn(process.execPath, ['--import', 'tsx', 'tests/load/generator.ts'], {
        windowsHide: true,
        env: {
          NODE_ENV: 'test',
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: process.env.TEMP,
        },
        signal,
        stdio: ['pipe', 'pipe', 'inherit'],
      })
  return new Promise<Run & { generator: Generator }>((resolve, reject) => {
    let generator: Generator | undefined
    let result: Run | undefined
    const fail = () => {
      runner.kill()
      reject(new Error('Generator connection failed'))
    }
    runner.once('error', fail)
    runner.stdin.once('error', fail)
    runner.stdout.once('error', fail)
    const reader = createInterface({ input: runner.stdout })
    reader.on('line', (line) => {
      try {
        if (!generator) {
          const ready = JSON.parse(line) as Generator
          if (ready.revision !== revision || (alias && (!revision || ready.dirty !== false))) return fail()
          generator = ready
          // Only the generated, short-lived test sessions cross this channel.
          runner.stdin.end(JSON.stringify(input))
        } else {
          if (result) return fail()
          result = JSON.parse(line) as Run
        }
      } catch {
        fail()
      }
    })
    runner.once('close', (code) => {
      reader.close()
      if (code === 0 && result && generator) resolve({ ...result, generator })
      else reject(new Error('Generator stopped'))
    })
  })
}
