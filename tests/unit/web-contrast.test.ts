import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const style = readFileSync(new URL('../../apps/web/src/styles/base.css', import.meta.url), 'utf8')
const colors = new Map(
  [...style.matchAll(/^\s*--([\w-]+):\s*#([\da-f]{3,6});/gim)].map((m) => [m[1]!, m[2]!]),
)

function luminance(name: string) {
  const color = colors.get(name)
  assert.ok(color, 'Missing color --' + name)
  const hex = color.length === 3 ? [...color].map((v) => v + v).join('') : color
  const rgb = [0, 2, 4].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!
}

function contrast(a: string, b: string, min = 4.5) {
  const x = luminance(a),
    y = luminance(b)
  const ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  assert.ok(ratio >= min, a + ' on ' + b + ' has contrast ' + ratio.toFixed(3) + ', expected at least ' + min)
}

test('Q1-08 B2-05: theme text including hints, selected options and status labels meets the contrast minimum', () => {
  for (const surface of ['surface', 'aside', 'subtle', 'blue-subtle', 'green-bg', 'amber-bg', 'red-bg']) {
    for (const text of ['text', 'text-secondary', 'muted']) contrast(text, surface)
    contrast('focus', surface, 3)
  }
  for (const color of ['green', 'amber', 'red']) contrast(color, color + '-bg')
  for (const text of ['blue', 'blue-strong']) {
    contrast(text, 'blue-subtle')
    contrast(text, 'surface')
  }
})
