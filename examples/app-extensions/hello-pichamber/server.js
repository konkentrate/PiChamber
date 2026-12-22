// Example PiChamber app extension.
//
// The host imports this module into the server process and awaits the default
// `activate(api)` export. Panels and commands are live while the extension is
// enabled; returning a cleanup function runs when it is disabled or the server
// stops.

const STORAGE_KEY = 'state';
const EMPTY_STATE = { greetings: 0, last: null };

const normalizeState = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...EMPTY_STATE };
  return {
    greetings: Number.isInteger(value.greetings) && value.greetings >= 0 ? value.greetings : 0,
    last: typeof value.last === 'string' ? value.last : null,
  };
};

const statusBlocks = (state) => [
  {
    component: 'section',
    props: {
      title: 'Hello PiChamber',
      count: state.greetings,
      blocks: [
        {
          component: 'kv',
          props: {
            rows: [
              { label: 'Greetings', value: String(state.greetings) },
              { label: 'Last', value: state.last ?? 'none' },
            ],
          },
        },
        {
          component: 'actions',
          props: {
            actions: [
              { label: 'Greet', command: 'greet', args: 'hello from blocks', variant: 'outline' },
              { label: 'Reset', command: 'reset', variant: 'ghost' },
            ],
          },
        },
      ],
    },
  },
];

const PAGE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: transparent; color: var(--pc-fg); font-family: var(--pc-font, system-ui, sans-serif); font-size: 13px; line-height: 1.45; }
  .wrap { display: grid; gap: 10px; padding: 12px; }
  .card { background: var(--pc-surface); border: 1px solid var(--pc-border); border-radius: 12px; padding: 10px 12px; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .title { font-size: 13px; font-weight: 600; }
  .muted { color: var(--pc-muted); font-size: 12px; }
  .num { font-size: 20px; font-weight: 600; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  button { background: var(--pc-surface); color: var(--pc-fg); border: 1px solid var(--pc-border); border-radius: 8px; padding: 4px 9px; font: inherit; font-size: 12px; line-height: 1.4; cursor: pointer; }
  button:hover:not(:disabled) { background: var(--pc-bg); }
  button:disabled { opacity: 0.45; cursor: default; }
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <div class="head"><span class="title">Hello PiChamber</span><span class="muted" id="last"></span></div>
    <div class="num" id="count">0</div>
    <div class="muted" id="summary">greetings sent</div>
    <div class="row">
      <button id="greet" type="button">Send greeting</button>
      <button id="increment" type="button">Increment only</button>
      <button id="reset" type="button">Reset</button>
    </div>
  </div>
</div>
<script>
  var count = document.getElementById('count');
  var last = document.getElementById('last');
  var buttons = Array.prototype.slice.call(document.querySelectorAll('button'));
  function render(data) {
    var state = data && typeof data === 'object' ? data : { greetings: 0, last: null };
    count.textContent = String(state.greetings || 0);
    last.textContent = state.last ? 'last: ' + state.last : 'no greetings yet';
  }
  function setBusy(busy) { buttons.forEach(function (b) { b.disabled = busy; }); }
  function run(command, args) {
    setBusy(true);
    return window.pichamber.run(command, args).catch(function () {}).then(function () { setBusy(false); });
  }
  window.pichamber.onData(render);
  render(window.pichamber.data);
  document.getElementById('greet').onclick = function () { run('greet', 'hello from page'); };
  document.getElementById('increment').onclick = function () { run('increment'); };
  document.getElementById('reset').onclick = function () { run('reset'); };
</script>
</body>
</html>`;

export default async function activate(api) {
  const readState = async () => normalizeState(await api.storage.get(STORAGE_KEY));

  const publish = async () => {
    const state = await readState();
    await api.ui.panel.update('status', { body: { blocks: statusBlocks(state) }, count: state.greetings });
    await api.ui.panel.update('page', { body: { html: PAGE_HTML, data: state } });
    return state;
  };

  const save = async (state) => {
    await api.storage.set(STORAGE_KEY, state);
    return publish();
  };

  await api.commands.register('greet', async (args) => {
    const state = await readState();
    const next = { greetings: state.greetings + 1, last: args || 'hello' };
    return save(next);
  });
  await api.commands.register('increment', async () => {
    const state = await readState();
    return save({ ...state, greetings: state.greetings + 1 });
  });
  await api.commands.register('reset', async () => {
    await api.storage.delete(STORAGE_KEY);
    return publish();
  });

  const state = await readState();
  await api.ui.panel.register({
    id: 'status',
    title: 'Hello status',
    icon: 'puzzle',
    badge: `${state.greetings} greetings`,
    count: state.greetings,
    body: { blocks: statusBlocks(state) },
  });
  await api.ui.panel.register({
    id: 'page',
    title: 'Hello page',
    icon: 'puzzle',
    body: { html: PAGE_HTML, data: state },
  });

  return async () => {
    await api.ui.panel.remove('status');
    await api.ui.panel.remove('page');
  };
}
