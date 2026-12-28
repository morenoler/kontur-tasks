import type { SheetRequest } from '../../domain/src/sheets.js'

export function updateValues(transport: typeof fetch = fetch) {
  return async ({ token, spreadsheet, range, values }: SheetRequest, signal: AbortSignal) => {
    // The host and operation are fixed. RAW preserves numbers and never runs a formula.
    const url = new URL(
      'https://sheets.googleapis.com/v4/spreadsheets/' +
        encodeURIComponent(spreadsheet) +
        '/values/' +
        encodeURIComponent(range),
    )
    url.searchParams.set('valueInputOption', 'RAW')
    const result = await transport(url, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        range,
        majorDimension: 'ROWS',
        values: values.map((row) => row.map((cell) => cell ?? '')),
      }),
    })
    await result.body?.cancel()
    return result.status
  }
}
