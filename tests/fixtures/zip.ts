import { crc32 } from 'node:zlib'

// Minimal stored entries for exercising the directory, CRC and size checks.
export function zip(files: Record<string, string>) {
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
