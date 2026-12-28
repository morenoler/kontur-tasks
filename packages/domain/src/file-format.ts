import { crc32 } from 'node:zlib'
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl'
import { fileMedia, maxFileSize, mediaForName } from '../../contracts/src/file-types.js'

const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex')
function png(data: Buffer) {
  if (!data.subarray(0, 8).equals(pngHeader)) return false
  let hasData = false
  for (let i = 8; i + 12 <= data.length;) {
    const n = data.readUInt32BE(i)
    const end = i + 8 + n
    if (end + 4 > data.length || crc32(data.subarray(i + 4, end)) !== data.readUInt32BE(end)) return false
    const type = data.toString('latin1', i + 4, i + 8)
    if (i === 8) {
      if (type !== 'IHDR' || n !== 13 || !data.readUInt32BE(i + 8) || !data.readUInt32BE(i + 12)) return false
    } else if (type === 'IHDR') return false
    if (type === 'IDAT' && n) hasData = true
    if (type === 'IEND') return hasData && !n && end + 4 === data.length
    i = end + 4
  }
  return false
}

function jpeg(data: Buffer) {
  if (data.length < 12 || data.readUInt16BE() !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9)
    return false
  let frame = false
  for (let i = 2; i + 4 < data.length;) {
    if (data[i++] !== 0xff) return false
    while (data[i] === 0xff) i++
    if (i + 3 > data.length) return false
    const marker = data[i++]!,
      length = data.readUInt16BE(i)
    if (length < 2 || i + length > data.length - 2) return false
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8 || !data.readUInt16BE(i + 3) || !data.readUInt16BE(i + 5)) return false
      frame = true
    }
    if (marker === 0xda) return frame && length >= 6 && i + length < data.length - 2
    i += length
  }
  return false
}

const text = (data: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(data)
async function xml(zip: ZipFile, entry: Entry, limit: number) {
  let size = 0,
    checksum = 0
  const chunks: Buffer[] = []
  const stream = await zip.openReadStreamPromise(entry)
  for await (const bytes of stream) {
    const chunk = bytes as Buffer
    size += chunk.length
    if (size > limit) throw Error('XML limit')
    checksum = crc32(chunk, checksum)
    if (size - chunk.length < 65536) chunks.push(chunk)
  }
  if (size !== entry.uncompressedSize || checksum !== entry.crc32) throw Error('Invalid entry')
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks), { stream: true })
}

// Never extract an Office archive to the filesystem. Read only the manifest
// and principal document with bounded expansion, sizes and CRC checks.
async function office(data: Buffer, doc: boolean) {
  const zip = await fromBufferPromise(data, { strictFileNames: true, validateEntrySizes: true })
  try {
    const main = doc ? 'word/document.xml' : 'xl/workbook.xml'
    const mime = doc ? fileMedia.docx : fileMedia.xlsx
    const seen = new Set<string>()
    let manifest = false,
      body = false,
      total = 0
    if (zip.entryCount > 5000) return false
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      total += entry.uncompressedSize
      if (
        total > 100 * 1024 * 1024 ||
        entry.isEncrypted() ||
        seen.has(name) ||
        /vbaproject\.bin$/i.test(name)
      )
        return false
      seen.add(name)
      if (name === '[Content_Types].xml') {
        const content = await xml(zip, entry, 65536)
        manifest = Array.from(content.matchAll(/<(?:(?:\w+):)?Override\b[^>]*>/gi)).some(
          ([tag]) =>
            tag.replaceAll("'", '"').includes('PartName="/' + main + '"') &&
            tag.replaceAll("'", '"').includes('ContentType="' + mime + '.main+xml"'),
        )
      } else if (name === main) {
        const content = await xml(zip, entry, 64 * 1024 * 1024)
        body = (doc ? /<(?:[\w.-]+:)?document(?:\s|\/?>)/ : /<(?:[\w.-]+:)?workbook(?:\s|\/?>)/).test(content)
      }
    }
    return manifest && body
  } finally {
    zip.close()
  }
}

export async function matchesFile(filename: string, data: Buffer) {
  if (!data.length || data.length > maxFileSize) return false
  try {
    switch (mediaForName(filename)) {
      case fileMedia.png:
        return png(data)
      case fileMedia.jpg:
        return jpeg(data)
      case fileMedia.pdf:
        return (
          /^%PDF-(?:1\.[0-7]|2\.0)\b/.test(data.toString('latin1', 0, 12)) &&
          /\d+\s+\d+\s+obj\b/.test(data.toString('latin1', 0, 4096)) &&
          /startxref\s+\d+\s+%%EOF\s*$/.test(data.toString('latin1', Math.max(0, data.length - 2048)))
        )
      case fileMedia.docx:
        return await office(data, true)
      case fileMedia.xlsx:
        return await office(data, false)
      case fileMedia.txt:
      case fileMedia.csv: {
        const value = text(data)
        return !value.startsWith('%PDF-') && !/\p{Cc}/u.test(value.replace(/[\n\r\t]/gu, ''))
      }
      default:
        return false
    }
  } catch {
    return false
  }
}
