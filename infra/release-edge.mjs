// This process exists only on the disposable internal Compose network.
// End TLS for the two fixed upstreams without modifying signed S3 headers or paths.
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { createServer } from 'node:tls'

const credentials = {
  cert: readFileSync('/verify.crt'),
  key: Buffer.from(process.env.VERIFY_TLS_KEY, 'base64'),
}
delete process.env.VERIFY_TLS_KEY

function endpoint(port, target, host) {
  const server = createServer(credentials, (client) => {
    const upstream = connect(target, host)
    function close() {
      upstream.destroy()
      client.destroy()
    }
    for (const socket of [client, upstream]) {
      socket.on('error', close)
      socket.on('close', close)
      socket.setTimeout(30000, close)
    }
    client.pipe(upstream).pipe(client)
  })
  server.listen(port, '0.0.0.0')
}

endpoint(8443, 3100, 'api')
endpoint(9443, 9000, 'objects')
