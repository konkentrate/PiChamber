import path from 'node:path';
import { AppError, createAppRegistry } from './registry.js';
import { createAppEnablement } from './store.js';

export const registerAppRoutes = (app, { express, requireAuth, dataDir, directory, registry = createAppRegistry({
  directory,
  enablement: createAppEnablement(path.join(dataDir, 'apps', 'enabled.json')),
}) }) => {
  const route = (handler) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method !== 'GET' && !req.is('application/json')) {
        throw new AppError(415, 'App mutations require JSON.');
      }
      res.json(await handler(req));
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).json({ error: error.message });
      } else {
        // Never forward extension errors (which may include server data) to a client.
        res.status(503).json({ error: 'The app request could not be completed.' });
      }
    }
  };
  const authenticate = requireAuth ?? ((_req, _res, next) => next());
  const parseJson = express.json({ limit: '256kb' });
  const parseAppJson = (req, res, next) => parseJson(req, res, (error) => {
    if (!error) return next();
    const status = [413, 415].includes(error.status) ? error.status : 400;
    const message = status === 413
      ? 'The app request exceeds the 256 KiB limit.'
      : status === 415
        ? 'The app request uses an unsupported content encoding.'
        : 'The app request is not valid JSON.';
    res.set('Cache-Control', 'no-store').status(status).json({ error: message });
  });
  app.get('/api/apps', authenticate, route(() => registry.list()));
  app.put('/api/apps/:appId/enabled', authenticate, parseAppJson, route(async ({ params, body }) => {
    await registry.setEnabled(params.appId, body?.enabled);
    return { enabled: body.enabled };
  }));
  app.get('/api/apps/:appId/panels/:panelId', authenticate, route(({ params }) => registry.view(params.appId, params.panelId)));
  app.post('/api/apps/:appId/panels/:panelId/actions/:action', authenticate, parseAppJson, route(({ params, body }) => (
    registry.invoke(params.appId, params.panelId, params.action, body?.input)
  )));
};
