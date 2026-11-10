import express from 'express';

import { registerAskRoutes } from './ask/routes.js';
import { registerDataRoutes } from './data/routes.js';
import { privateFiles } from './private-files.js';
import { registerAgentRoutes } from './agent/routes.js';
import { registerQualityRoutes } from './eval/routes.js';
import { registerRagRoutes } from './ask/rag-routes.js';

export function createApp({ askOptions } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(privateFiles);
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (!['127.0.0.1', 'localhost'].includes(req.hostname)
      || (origin && origin !== `${req.protocol}://${req.get('host')}`)) {
      return res.status(403).json({ error: '稍后再试' });
    }
    next();
  });
  app.use(['/api/admin/prompts','/api/admin/preview','/api/admin/rag'], express.json({ limit: '1mb' }));
  app.use('/api', express.json({ limit: '32kb' }));

  registerAskRoutes(app, askOptions);
  registerRagRoutes(app, askOptions);
  registerQualityRoutes(app, askOptions);
  registerDataRoutes(app, askOptions);
  registerAgentRoutes(app, askOptions);
  app.use('/api', (req, res) => res.status(404).json({ error: '稍后再试' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(400).json({ error: '稍后再试' });
  });
  return app;
}
