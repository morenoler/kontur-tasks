import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, globSync, existsSync } from 'node:fs'
import { resolve, relative, sep } from 'node:path'
import ts from 'typescript'

test('A2-01 A2-02 Q3-01: strict compilation, runtime dependencies and application boundaries', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.match(pkg.packageManager, /^pnpm@10\./)
  assert.ok(pkg.engines.node.includes('24'))
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    assert.match(String(version), /^\d+\.\d+\.\d+$/, name)
  }
  assert.equal(JSON.parse(readFileSync('tsconfig.json', 'utf8')).compilerOptions.strict, true)
  for (const path of [
    'docs/spec.md',
    'docs/coverage.json',
    'docs/progress.md',
    'docs/decisions/0001-runtime.md',
    'pnpm-lock.yaml',
    'apps/worker/src/main.ts',
    'apps/web/src/main.tsx',
    'apps/api/src/main.ts',
    'packages/db/src/migrate.ts',
  ])
    assert.ok(existsSync(path), path)
  const files = globSync(['apps/**/src/**/*.ts', 'apps/**/src/**/*.tsx', 'packages/**/src/**/*.ts'])
  assert.ok(files.length > 10)
  for (const file of files) {
    const key = file.split(sep).join('/')
    const imports = ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles
    for (const imported of imports) {
      if (!imported.fileName.startsWith('.')) continue
      const dest = relative(process.cwd(), resolve(file, '..', imported.fileName))
        .split(sep)
        .join('/')
      if (key.startsWith('apps/web/'))
        assert.match(dest, /^(apps\/web\/|packages\/contracts\/)/, key + ' imports ' + dest)
      if (key.startsWith('packages/')) assert.ok(!dest.startsWith('apps/'), dest)
      if (key.startsWith('packages/domain/')) assert.ok(!dest.startsWith('packages/adapters/'), dest)
    }
  }
})

test('A1-04 Q3-04: normative requirements, contract owner and new decision records are discoverable', () => {
  const read = (file: string) => readFileSync(file, 'utf8')
  assert.match(read('docs/spec.md'), /Нормативный приоритет/)
  assert.match(read('docs/runbooks/implementation.md'), /интегратор.*packages\/contracts/)
  assert.ok(globSync('docs/decisions/*.md').length > 0)
  assert.match(read('docs/decisions/0001-runtime.md'), /Последствия/)
})
