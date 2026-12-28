import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { test } from 'node:test'
import { actionLabels } from '../../apps/web/src/policy-text.js'
import { projectActions } from '../../packages/contracts/src/project-actions.js'
import { organizationAction } from '../../packages/contracts/src/policy.js'
import { aiStates } from '../../packages/contracts/src/ai-options.js'
import { changeStates } from '../../packages/contracts/src/ops-change-options.js'
import { incidentState } from '../../packages/contracts/src/ops-incidents.js'
import { slaStates } from '../../packages/contracts/src/service-queue-options.js'
import { permissionsFor } from '../../packages/domain/src/permissions.js'

test('Q3-06: the operator reference covers every assignable action with current labels and default grants', () => {
  const doc = readFileSync('docs/permissions.md', 'utf8')
  const roles = ['viewer', 'guest', 'member', 'agent', 'project_admin'] as const
  const rows = doc.split(/\r?\n/).filter((line) => line.startsWith('| \u0060'))
  assert.equal(rows.length, projectActions.length)
  for (const [index, action] of projectActions.entries()) {
    const cells = rows[index]!.split('|')
      .slice(1, -1)
      .map((v) => v.trim())
    assert.deepEqual(cells.slice(0, 2), ['\u0060' + action + '\u0060', actionLabels[action][0]])
    const expected = roles.map((role) => {
      if (permissionsFor({ role, allows: [], denies: [] }).includes(action)) return 'Да'
      if (action === 'comment.internal' && ['project_admin', 'agent'].includes(role)) return 'Служба'
      return '—'
    })
    assert.deepEqual(cells.slice(2), expected, action)
  }
  for (const action of organizationAction.options) assert.ok(doc.includes('\u0060' + action + '\u0060'))
})

function documentText(file: string) {
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
}

function withoutExamples(text: string) {
  return text.replace(/^(~~~|\x60\x60\x60)[^\n]*\n[\s\S]*?^\1\s*$/gm, '')
}

test('Q3-06: local reference links, internal headings and screenshots resolve inside the delivery', () => {
  const files = [
    'README.md',
    ...readdirSync('docs', { encoding: 'utf8', recursive: true })
      .filter((file) => file.endsWith('.md'))
      .map((file) => 'docs/' + file.replaceAll('\\', '/')),
  ]
  const pages = new Map(files.map((file) => [file, withoutExamples(documentText(file))]))
  const sections = new Map<string, Set<string>>()
  for (const [file, text] of pages) {
    const headings = new Set<string>()
    for (const [, title] of text.matchAll(/^[#]{1,6} (.+)$/gm)) {
      const slug = title!
        .toLowerCase()
        .replace(/[^\p{Letter}\p{Number}\s_-]/gu, '')
        .trim()
        .replaceAll(' ', '-')
      let index = 0
      let unique = slug
      while (headings.has(unique)) unique = slug + '-' + ++index
      headings.add(unique)
    }
    for (const [, id] of text.matchAll(/<a id="([^"]+)"/g)) headings.add(id!)
    sections.set(file, headings)
  }
  for (const [file, text] of pages) {
    for (const [, url] of text.matchAll(/\]\(([^()\s]+)\)/g)) {
      if (/^https?:\/\//.test(url!)) continue
      const [path, fragment] = url!.split('#')
      const full = path ? posix.join(posix.dirname(file), decodeURIComponent(path)) : file
      const link = file + ' → ' + url
      assert.ok(!/^(?:\.\.(?:\/|$)|[a-z]+:|\/)/i.test(full) && !full.includes('\\'), link)
      assert.ok(existsSync(full), link)
      if (fragment && full.endsWith('.md')) {
        assert.ok(sections.get(full)?.has(decodeURIComponent(fragment)), link)
      }
      if (full.endsWith('.png')) {
        assert.ok(readFileSync(full).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), link)
      }
    }
  }
})

test('Q3-06: the diagrams refer to actual foreign keys and the published states of each process', () => {
  const text = documentText('docs/architecture.md')
  const schema = documentText('docs/schema.md')
  const edges = [...text.matchAll(/^\s*(\w+) \|\|--o[|{] (\w+) : /gm)]
  assert.ok(edges.length >= 20)
  for (const [, parent, child] of edges) {
    const table = schema.split('### ' + child + '\n')[1]?.split('\n#')[0]
    assert.ok(table?.includes('REFERENCES ' + parent + '('), child + ' → ' + parent)
  }
  const diagrams = [...text.matchAll(/stateDiagram-v2\n([\s\S]+?)\x60\x60\x60/g)].map((m) => m[1]!)
  const groups = [aiStates, changeStates, incidentState.options, slaStates]
  for (const states of groups) {
    const diagram = diagrams.find((entry) => entry.includes('[*] --> ' + states[0] + '\n'))
    assert.ok(diagram, states.join(', '))
    const actual = new Set<string>()
    for (const line of diagram.split('\n')) {
      const [from, to] = line.trim().split(' : ')[0]!.split(' --> ')
      if (from && from !== '[*]') actual.add(from)
      if (to && to !== '[*]') actual.add(to)
    }
    assert.deepEqual(actual, new Set<string>(states))
  }
})
