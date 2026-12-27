import { createServer } from './server.js'

const { app, config } = await createServer()
app.enableShutdownHooks(['SIGINT', 'SIGTERM'])
await app.listen(config.API_PORT, config.API_HOST)
console.log(
  JSON.stringify({
    time: new Date().toISOString(),
    severity: 'info',
    operation: 'api.started',
    port: config.API_PORT,
  }),
)
