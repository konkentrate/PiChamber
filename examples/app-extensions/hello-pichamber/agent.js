// Optional agent entry: loaded into PiChamber sessions as a Pi extension while
// the app extension is enabled. Plain Pi CLI runs do not load app-extension
// agent entries; pass this file with `--extension` if a headless run needs it.

export default function helloAgent(pi, app) {
  pi.registerTool({
    name: 'hello_ping',
    label: 'Ping Hello PiChamber',
    description: 'Return a short hello from the Hello PiChamber app extension.',
    parameters: { type: 'object', properties: {} },
    async execute() {
      return { content: [{ type: 'text', text: `pong from ${app.id}` }], details: { extensionId: app.id } };
    },
  });

  pi.on('session_start', () => {
    try {
      const active = pi.getActiveTools();
      if (!active.includes('hello_ping')) pi.setActiveTools([...active, 'hello_ping']);
    } catch {}
  });
}
