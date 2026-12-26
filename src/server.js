// Entry point: one Express app serves the REST API, the MCP endpoint and the Genie web page.
import express from 'express';
import { config } from './config.js';
import { initDb } from './db/index.js';
import { seed } from './db/seed.js';
import { loadCatalog } from './services/catalog.js';
import { api } from './routes/api.js';
import { handleMcp } from './mcp/server.js';

export async function createApp() {
  await initDb();
  await seed();
  await loadCatalog();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    res.set('x-content-type-options', 'nosniff');
    next();
  });

  // MCP over Streamable HTTP. Stateless, so GET (server-initiated stream) and DELETE are not used.
  app.post('/mcp', (req, res, next) => handleMcp(req, res).catch(next));
  app.get('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST' }, id: null }));
  app.delete('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').end());

  app.use('/api', api);
  // Group order links open the friends' page.
  app.get('/g/:code', (_req, res) => res.sendFile(new URL('../public/group.html', import.meta.url).pathname));
  app.use(express.static(new URL('../public', import.meta.url).pathname, { extensions: ['html'] }));
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = await createApp();
  app.listen(config.port, () => console.log(`Twiggy running on http://localhost:${config.port}`));
}
