import { providerConfig, publicConfig } from './provider.js';
import { AS_OF, DATA_START, examples } from './catalog.js';
import { runtimeStore } from './runtime-store.js';
import { registerAdminRoutes } from './admin-routes.js';
export function registerAskRoutes(app, options = {}) {
  const store = options.store || runtimeStore();
  registerAdminRoutes(app, { ...options, store });
  app.get('/api/ask/config', (req, res) => {
    const config = options.config || providerConfig(process.env, store);
    const { provider, model, configured, realModel } = publicConfig(config);
    res.json({ provider, model, configured, realModel, isDemo: true, asOf: AS_OF, dataStart: DATA_START, examples, promptVersion: store.release().active });
  });
}
