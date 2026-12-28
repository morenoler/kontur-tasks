import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, readFile } from 'node:fs/promises'
import { join } from 'node:path'

function openssl() {
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    const git = join(process.env.ProgramFiles, 'Git', 'usr', 'bin', 'openssl.exe')
    if (existsSync(git)) return git
  }
  return 'openssl'
}

// Test-only certificate. The host trust store stays untouched. The private key is
// available only to the isolated TLS endpoint and never to the application images.
export async function localCertificate(directory: string) {
  const certificate = join(directory, 'test-ca.crt')
  const key = join(directory, 'edge.key')
  const request = spawnSync(
    openssl(),
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=app.release.test',
      '-addext',
      'subjectAltName=DNS:app.release.test,DNS:objects.release.test,DNS:fixtures.release.test,IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      certificate,
    ],
    { cwd: directory, stdio: 'ignore', windowsHide: true, timeout: 30000 },
  )
  if (request.status !== 0)
    throw new Error('Could not generate a local test certificate. Check OpenSSL availability.')
  await chmod(certificate, 0o644)
  return {
    certificate,
    key: (await readFile(key)).toString('base64'),
  }
}
