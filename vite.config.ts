/// <reference types="vitest" />
import { appendFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const DEV_LOG_DIR = resolve(__dirname, 'logs')
const DEV_LOG_FILE = resolve(DEV_LOG_DIR, 'app.jsonl')

// Dev server only: accepts batches of log entries from the browser
// (see src/dev-log.ts) and appends them as JSON lines to logs/app.jsonl.
function devLog(): Plugin {
  return {
    name: 'dev-log',
    apply: 'serve',
    configureServer(server) {
      mkdirSync(DEV_LOG_DIR, { recursive: true })
      server.middlewares.use('/__dev-log', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end()
          return
        }
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        req.on('end', () => {
          try {
            const entries = JSON.parse(body) as unknown[]
            appendFileSync(DEV_LOG_FILE, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
            res.statusCode = 204
          } catch (err) {
            server.config.logger.error(`[dev-log] ${String(err)}`)
            res.statusCode = 400
          }
          res.end()
        })
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), devLog()],
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
  },
})
