// Проверка штатного процесса на Windows и Linux без принудительного завершения.
process.once('message', () => process.emit('SIGTERM', 'SIGTERM'))
await import('../../apps/worker/src/main.js')
