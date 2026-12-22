import { createPiEventStreamRegistry, openPiEventStream } from '../pi/event-stream.js';
import { AppExtensionError } from './manifest.js';

const statusFor = (code) => ({
  APP_NOT_FOUND: 404,
  APP_COMMAND_NOT_FOUND: 404,
  APP_PANEL_NOT_FOUND: 404,
  INVALID_APP_REQUEST: 400,
  INVALID_APP_COMMAND: 400,
  INVALID_APP_PANEL: 400,
  INVALID_APP_STORAGE: 400,
  APP_EXTENSION_DISABLED: 409,
  APP_COMMAND_FAILED: 500,
  APP_ACTIVATION_FAILED: 500,
  APP_EXTENSIONS_UNREADABLE: 500,
}[code] ?? 500);

const sendError = (res, error) => {
  const code = typeof error?.code === 'string' ? error.code : 'APP_EXTENSION_FAILED';
  res.status(statusFor(code)).json({ error: { code, ...(error?.message ? { message: error.message } : {}) } });
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export const registerAppExtensionRoutes = (app, { service, eventStreamRegistry = createPiEventStreamRegistry() }) => {
  app.get('/api/app-extensions', async (_req, res) => {
    try { res.json({ extensions: await service.list() }); } catch (error) { sendError(res, error); }
  });
  app.put('/api/app-extensions/:id', async (req, res) => {
    if (!isRecord(req.body) || typeof req.body.enabled !== 'boolean') {
      res.status(400).json({ error: { code: 'INVALID_APP_REQUEST' } });
      return;
    }
    try { res.json(await service.setEnabled(req.params.id, req.body.enabled)); } catch (error) { sendError(res, error); }
  });
  app.get('/api/app-extensions/surfaces', async (_req, res) => {
    try { res.json(await service.panelsSnapshot()); } catch (error) { sendError(res, error); }
  });
  app.get('/api/app-extensions/events', async (req, res) => {
    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.flushHeaders?.();
    let unsubscribe = null;
    openPiEventStream({
      req,
      res,
      subscribe: async ({ onEvent }) => {
        unsubscribe = await service.subscribePanels(onEvent);
        return () => unsubscribe?.();
      },
      projectFrame: (frame) => frame,
      registry: eventStreamRegistry,
      respondWithError: (error) => {
        if (!res.headersSent) sendError(res, error);
        else if (!res.writableEnded && !res.destroyed) res.end();
      },
    });
  });
  app.post('/api/app-extensions/:id/commands/:command', async (req, res) => {
    const body = req.body;
    if (body !== undefined && body !== null && !isRecord(body)) {
      res.status(400).json({ error: { code: 'INVALID_APP_REQUEST' } });
      return;
    }
    if (isRecord(body) && body.args !== undefined && typeof body.args !== 'string') {
      res.status(400).json({ error: { code: 'INVALID_APP_REQUEST' } });
      return;
    }
    try {
      const result = await service.runCommand(req.params.id, req.params.command, isRecord(body) ? body.args : undefined);
      res.json(result);
    } catch (error) {
      if (!(error instanceof AppExtensionError)) {
        sendError(res, new AppExtensionError('APP_COMMAND_FAILED', String(error?.message ?? error).slice(0, 300)));
        return;
      }
      sendError(res, error);
    }
  });
  return { closeEventStreams: () => eventStreamRegistry.closeAll() };
};
