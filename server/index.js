import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApp } from './app.js';

const app = createApp();
const server = createServer(app);
const port = Number(process.env.PORT || 5173);

if (process.argv.includes('--dev')) {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({ server: { middlewareMode: true, ws: { server } } });
  app.use(vite.middlewares);
} else {
  app.use(express.static(fileURLToPath(new URL('../dist', import.meta.url))));
  app.get('/{*path}', (req, res) => res.sendFile(fileURLToPath(new URL('../dist/index.html', import.meta.url))));
}

server.listen(port, '127.0.0.1', () => console.log(`营销助手：http://127.0.0.1:${port}`));
