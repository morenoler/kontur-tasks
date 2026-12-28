import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { matchesFile } from '../../packages/domain/src/file-format.js'
import { mediaForName } from '../../packages/contracts/src/file-types.js'

// Minimal stored entries for exercising the directory, CRC and size checks.
function zip(files: Record<string, string>) {
  const body: Buffer[] = [],
    index: Buffer[] = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path),
      data = Buffer.from(content)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt32LE(crc32(data), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(name.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(20, 4)
    header.copy(record, 6, 4, 30)
    record.writeUInt32LE(offset, 42)
    body.push(header, name, data)
    index.push(record, name)
    offset += header.length + name.length + data.length
  }
  const end = Buffer.alloc(22),
    directory = Buffer.concat(index)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(index.length / 2, 8)
  end.writeUInt16LE(index.length / 2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...body, directory, end])
}

test('Q1-03: validate the actual image, plain text and PDF format against the extension', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const pdf = Buffer.from(
    '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nxref\n0 1\n0000000000 65535 f\ntrailer\n<< /Root 1 0 R >>\nstartxref\n45\n%%EOF\n',
  )
  const jpeg = Buffer.from(
    'ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffda0008010100003f002bffd9',
    'hex',
  )
  for (const [name, data] of Object.entries({
    'a.PNG': png,
    'б.jpg': jpeg,
    'a.jpeg': jpeg,
    'a.pdf': pdf,
    'a.txt': Buffer.from('Привет\n'),
    'b.csv': Buffer.from('имя,балл\r\nИван,2'),
  })) {
    assert.ok(mediaForName(name))
    assert.equal(await matchesFile(name, data), true, name)
  }
  for (const [name, data] of Object.entries({
    'a.bmp': png,
    'a.jpg': png,
    'a.png': jpeg,
    'a.docx': pdf,
    'a.pdf': Buffer.from('%PDF-1.2'),
    'a.jpeg': Buffer.from('ffd8ff00ffd9', 'hex'),
    'a.txt': png,
    'a.csv': Buffer.from([0, 7, 10]),
    'b.txt': Buffer.from([255, 254, 253]),
    'b.png': png.subarray(0, 20),
    'c.txt': pdf,
    'd.txt': Buffer.alloc(0),
  }))
    assert.equal(await matchesFile(name, data), false, name)
  png[24] = png[24]! ^ 1
  assert.equal(await matchesFile('image.png', png), false)
  for (const bad of [
    '../note.txt',
    'folder\\a.jpg',
    'image.png.exe',
    'x.txt\r\n',
    'file.pdf:extra.txt',
    '.pdf',
    'photo\u202epng.jpg',
  ])
    assert.equal(mediaForName(bad), null, bad)
})

test('Q1-03: Office packages require their own primary document, bounded contents and valid CRC', async () => {
  for (const kind of ['docx', 'xlsx']) {
    const doc = kind === 'docx'
    const entry = doc ? 'word/document.xml' : 'xl/workbook.xml'
    const role = doc ? 'wordprocessingml.document' : 'spreadsheetml.sheet'
    const files = {
      '[Content_Types].xml': `<Types><Override PartName="/${entry}" ContentType="application/vnd.openxmlformats-officedocument.${role}.main+xml"/></Types>`,
      [entry]: doc ? '<w:document><w:body/></w:document>' : '<workbook><sheets/></workbook>',
    }
    const name = 'book.' + kind,
      buf = zip(files)
    assert.equal(await matchesFile(name, buf), true)
    assert.equal(await matchesFile(doc ? 'book.xlsx' : 'book.docx', buf), false)
    for (const invalid of [
      zip({ [entry]: 'not xml' }),
      zip({ ...files, 'word/vbaProject.bin': 'macro' }),
      zip({ ...files, '../dir': 'junk' }),
      zip({ ...files, [entry]: '<wrong/>' }),
      zip({ ...files, 'nested.bin': '1' }).subarray(0, 32),
    ]) {
      assert.equal(await matchesFile(name, invalid), false)
    }
    buf[buf.indexOf('ContentType="') + 1] = 65
    assert.equal(await matchesFile(name, buf), false)
  }
})
