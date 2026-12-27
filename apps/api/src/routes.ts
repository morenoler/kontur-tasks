import type { FastifyInstance } from 'fastify'
import type { Services } from './services.js'

export async function registerRoutes(router: FastifyInstance, { config }: Services) {
  router.get('/api/v1/auth/options', async () => ({ demo_enabled: config.demo }))
}
