import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { availableParallelism, cpus, totalmem, release } from 'node:os'
import pg from 'pg'
import { createServer } from '../apps/api/src/server.js'
import { Telemetry } from '../packages/adapters/src/observability.js'
import { importCheck } from '../tests/load/import.js'
import { measure } from '../tests/load/measure.js'
import { profiles, type Profile } from '../tests/load/profile.js'
import { isolatedCluster, seed } from '../tests/load/seed.js'
import { checkAlias } from '../tests/load/transport.js'
import { RequestFailure } from '../tests/load/client.js'

function environment(alias?: string) {
  let revision: string | null = null,
    dirty: boolean | null = null
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    dirty = !!execFileSync('git', ['status', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    /* A source distribution can lack git metadata. */
  }
  return {
    revision,
    dirty,
    platform: process.platform,
    release: release(),
    node: process.version,
    arch: process.arch,
    cpu: cpus()[0]?.model,
    logical_cpus: availableParallelism(),
    ram_bytes: totalmem(),
    image: 'source checkout',
    generator: alias
      ? 'Separate Node process, SSH loopback forward'
      : 'Node child process on API host, loopback HTTP',
    reference_hardware: alias ? null : false,
  }
}

async function test(profile: Profile, alias?: string) {
  const preset = profiles[profile],
    host = environment(alias)
  if (alias) {
    checkAlias(alias)
    if (!host.revision || host.dirty !== false) throw Error('The remote profile requires a clean checkout')
  }
  const cluster = await isolatedCluster()
  const client = new pg.Client({ connectionString: cluster.adminUrl })
  const path = 'reports/load-' + profile + '.json'
  console.log('Q1-04 ·', profile, '· локальная изолированная база')
  try {
    await client.connect()
    const { data, group, csv } = await seed(cluster, client, profile)
    console.log('Данные ·', JSON.stringify(data))
    const { app } = await createServer({ ...cluster, staticRoot: false, telemetry: new Telemetry(() => {}) })
    try {
      await app.listen(0, '127.0.0.1')
      const target = { url: await app.getUrl(), origin: cluster.config.WEB_ORIGIN }
      const result = await measure(
        cluster.db,
        client,
        { ...target, sessions: group, profile },
        host.revision,
        alias,
      )
      const info = { profile, host, data, preset, ...result }
      console.table(result.report.metrics)
      console.log(
        'Успешных запросов/с ·',
        result.report.rps,
        '· ошибки',
        JSON.stringify(result.report.errors),
        '· потеряно',
        result.loss,
      )
      await mkdir('reports', { recursive: true })
      await writeFile(path, JSON.stringify({ ...info, csv: null, pass: false }, null, 2) + '\n')
      const transfer = await importCheck(
        target,
        cluster.db,
        client,
        cluster.config.SESSION_SECRET,
        csv,
        preset.csv,
      )
      const pass = result.pass && transfer.pass
      console.log('CSV ·', JSON.stringify(transfer))
      await writeFile(path, JSON.stringify({ ...info, csv: transfer, pass }, null, 2) + '\n')
      console.log('Отчёт ·', path, '· эталонная среда не подтверждена')
      const valid =
        result.report.total === result.report.success &&
        result.streams &&
        result.report.sse_complete &&
        result.loss === 0 &&
        result.report.metrics.every((m) => m.count > 0) &&
        transfer.complete &&
        transfer.replay &&
        transfer.progress
      if (profile === 'full' ? !pass : !valid) process.exitCode = 1
    } finally {
      await app.close()
    }
  } finally {
    try {
      await client.end()
    } finally {
      await cluster.close()
    }
  }
}
const flag = process.argv[2] ?? '--full'
const remote = process.argv[3] === '--ssh' && process.argv.length === 5 && !!process.argv[4]
if ((process.argv.length > 3 && !remote) || !['--full', '--pilot', '--smoke'].includes(flag)) {
  console.error('pnpm test:load [--smoke | --pilot | --full] [--ssh <alias>]')
  process.exitCode = 1
} else {
  await test(flag.slice(2) as Profile, remote ? process.argv[4] : undefined).catch((error: unknown) => {
    // Do not print database URLs, raw HTTP data, cookies or generated command bodies.
    console.error(
      'Сбой замера ·',
      error instanceof RequestFailure ? error.reason : error instanceof Error ? error.name : 'unknown',
    )
    if (error instanceof Error)
      console.error(
        error.stack
          ?.split('\n')
          .filter((line) => line.trim().startsWith('at '))
          .slice(0, 4)
          .join('\n'),
      )
    process.exitCode = 1
  })
}
