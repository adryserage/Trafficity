import { createServer } from 'node:http'
import { configFromEnv, createProxy } from './proxy.ts'

let config
try {
  config = configFromEnv(process.env)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
const handle = createProxy(config)
const server = createServer((req, res) => {
  handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})
server.listen(Number(process.env.PORT) || 8080)
process.on('SIGTERM', () => server.close(() => process.exit(0)))
