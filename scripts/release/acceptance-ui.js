/* global window, document */
;(() => {
  const filters = document.querySelector('.filters')
  const query = document.getElementById('query')
  const selects = [...filters.querySelectorAll('select')]
  const count = document.getElementById('count')
  const empty = document.getElementById('empty')
  const records = document.querySelector('.records')
  const more = document.querySelector('.more')
  const next = document.getElementById('next')
  const all = document.getElementById('all')
  const normalize = (s) => s.toLowerCase().replaceAll('ё', 'е')
  const entries = [...records.querySelectorAll('.record')].map((row) => ({
    row,
    text: normalize(row.textContent),
  }))
  const ids = new Set(entries.map(({ row }) => normalize(row.id)))
  const batch = 20
  let matches = []
  let limit = batch

  function display(size) {
    const visible = new Set(matches.slice(0, size))
    for (const { row } of entries) row.hidden = !visible.has(row)
    empty.hidden = matches.length !== 0
    records.hidden = !empty.hidden
    const remaining = matches.length - visible.size
    count.textContent = visible.size + ' из ' + matches.length
    more.hidden = remaining === 0
    next.hidden = remaining <= batch
    next.textContent = 'Ещё ' + batch
    all.textContent = 'Показать все (' + matches.length + ')'
  }
  function apply() {
    const value = normalize(query.value).trim()
    const exact = ids.has(value)
    const words = value.split(/\s+/)
    matches = entries
      .filter(
        ({ row, text }) =>
          selects.every((s) => !s.value || s.value === row.dataset[s.id]) &&
          (exact ? normalize(row.id) === value : words.every((word) => text.includes(word))),
      )
      .map(({ row }) => row)
    limit = batch
    display(limit)
  }
  function reset() {
    query.value = ''
    for (const select of selects) select.value = ''
    apply()
  }
  function reveal(row) {
    row.querySelector('summary').focus({ preventScroll: true })
    row.scrollIntoView({ block: 'start' })
  }
  function expand(size) {
    const first = matches[limit]
    limit = size
    display(limit)
    if (first) reveal(first)
  }
  function jump() {
    const anchor = window.location.hash.slice(1)
    const target = document.getElementById(anchor)
    if (!target?.classList.contains('record')) return
    if (!matches.includes(target)) reset()
    if (target.hidden) {
      limit = Math.ceil((matches.indexOf(target) + 1) / batch) * batch
      display(limit)
    }
    target.open = true
    reveal(target)
  }
  filters.hidden = false
  const print = document.querySelector('.print')
  print.hidden = false
  print.addEventListener('click', () => window.print())
  filters.querySelector('.reset').addEventListener('click', () => {
    reset()
    query.focus()
  })
  next.addEventListener('click', () => expand(limit + batch))
  all.addEventListener('click', () => expand(matches.length))
  query.addEventListener('input', apply)
  for (const select of selects) select.addEventListener('change', apply)
  window.addEventListener('hashchange', jump)
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[href^="#"]')
    if (
      link &&
      link.hash === window.location.hash &&
      !e.defaultPrevented &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !e.altKey
    )
      jump()
  })
  const opened = new Set()
  window.addEventListener('beforeprint', () => {
    display(matches.length)
    for (const details of document.querySelectorAll(
      '.adapters details, .physical details, .stories, .record[data-state="blocked"]',
    )) {
      if (details.hidden || details.open) continue
      opened.add(details)
      details.open = true
    }
  })
  window.addEventListener('afterprint', () => {
    for (const details of opened) details.open = false
    opened.clear()
    display(limit)
  })
  apply()
  jump()
})()
