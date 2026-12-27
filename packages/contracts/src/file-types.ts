export const maxFileSize = 25 * 1024 * 1024
export const maxSelection = 10
export const fileMedia = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const
export const acceptedFiles = Object.keys(fileMedia)
  .map((ext) => '.' + ext)
  .join(',')
export function mediaForName(name: string) {
  if (name.length > 200 || name.trim() !== name || /[\p{Cc}\p{Cf}\\/:*?"<>|]/u.test(name)) return null
  const pos = name.lastIndexOf('.')
  if (pos < 1 || !name.slice(0, pos).replace(/[.\s]/gu, '')) return null
  const ext = name.slice(pos + 1).toLowerCase()
  return Object.hasOwn(fileMedia, ext) ? fileMedia[ext as keyof typeof fileMedia] : null
}
