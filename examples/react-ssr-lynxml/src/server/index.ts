import { serve } from '@hono/node-server';

import { createSsrApp } from './app.js';

const port = Number.parseInt(process.env['PORT'] ?? '3000', 10);
const hostname = process.env['HOST'] ?? '127.0.0.1';
const app = createSsrApp();

const server = serve(
  {
    fetch: app.fetch,
    hostname,
    port,
  },
  (info) => {
    console.info(`HONO_SSR_READY http://${hostname}:${info.port}`);
  },
);

const shutdown = () => {
  server.close();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
