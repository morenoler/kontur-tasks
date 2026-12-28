import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'

export type JourneyFixture = {
  origin: string
  shop: boolean
  service: boolean
  password: string
}

// Service profiles use the compiled domain library in the tools image.
// The deterministic chat peer uses exactly the same replies as the source suite.
export async function peerFiles(directory: string) {
  const emit = async (name: 'ollama' | 'browser-chat' | 'service-customers') => {
    const source = await readFile('tests/fixtures/' + name + '.ts', 'utf8')
    const result = ts.transpileModule(source, {
      fileName: name + '.ts',
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
    })
    if (result.diagnostics?.length) throw new Error('Cannot prepare journey fixture ' + name)
    const file = join(directory, name + '.js')
    await writeFile(file, result.outputText, { flag: 'wx', mode: 0o644 })
    return file
  }
  return {
    VERIFY_CUSTOMERS: await emit('service-customers'),
    VERIFY_OLLAMA: await emit('ollama'),
    VERIFY_CHAT: await emit('browser-chat'),
  }
}

export function validateFixture(f: JourneyFixture) {
  if (
    !/^https:\/\/127\.0\.0\.1:\d{1,5}$/.test(f.origin) ||
    new URL(f.origin).origin !== f.origin ||
    Number(new URL(f.origin).port) < 1024 ||
    !/^[a-f0-9]{64}$/.test(f.password)
  )
    throw new Error('Expected a random loopback address and disposable credentials.')
}
