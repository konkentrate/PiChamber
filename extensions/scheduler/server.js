import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { computeNextRun, formatSchedule, parseScheduleText, readSchedules, schedulesFile, writeSchedules } from './schedule.js';

const PANEL_ID = 'scheduler';
const TICK_MS = 15_000;
const MAX_OUTPUT = 4_000;

const piCliPath = () => {
  if (process.env.PICHAMBER_PI_CLI) return process.env.PICHAMBER_PI_CLI;
  if (typeof process.argv[1] === 'string' && process.argv[1]) {
    const candidate = path.resolve(path.dirname(process.argv[1]), '..', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'cli.js');
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

const runHeadlessPi = (schedule) => new Promise((resolve) => {
  const cli = piCliPath();
  if (!cli) {
    resolve({ status: 'failed', output: null, error: 'Pi CLI was not found.' });
    return;
  }
  const args = ['--mode', 'json', '-p', '--no-session', schedule.prompt];
  let proc;
  try {
    proc = spawn(process.execPath, [cli, ...args], { cwd: schedule.cwd || homedir(), env: { ...process.env, PICHAMBER: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    resolve({ status: 'failed', output: null, error: String(error?.message ?? error).slice(0, 300) });
    return;
  }
  let output = '';
  let stderr = '';
  let killed = false;
  const timer = setTimeout(() => { killed = true; proc.kill('SIGTERM'); setTimeout(() => proc.kill('SIGKILL'), 5000).unref?.(); }, 10 * 60_000);
  timer.unref?.();
  proc.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    output = (output + text).slice(-MAX_OUTPUT);
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        const msg = event.message ?? event;
        if (msg?.role === 'assistant' && Array.isArray(msg.content)) {
          const said = msg.content.map((part) => part?.type === 'text' ? part.text ?? '' : '').join('');
          if (said.trim()) output = said.slice(-MAX_OUTPUT);
        }
      } catch {}
    }
  });
  proc.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-MAX_OUTPUT); });
  proc.on('close', (code) => {
    clearTimeout(timer);
    if (killed) resolve({ status: 'failed', output: output || null, error: 'Timed out.' });
    else if (code === 0) resolve({ status: 'succeeded', output: output.trim() || null, error: null });
    else resolve({ status: 'failed', output: output || null, error: (stderr.trim() || `Exited with code ${code}.`).slice(0, 300) });
  });
});

const buildBlocks = (schedules, error) => {
  const blocks = [];
  if (error) blocks.push({ component: 'markdown', props: { body: `Could not load schedules: ${error}` } });
  if (schedules.length === 0) {
    blocks.push({ component: 'markdown', props: { body: 'No schedules yet. Ask the agent to create one with the scheduling tools.' } });
  }
  for (const s of schedules) {
    const rows = [
      { label: 'When', value: s.schedule },
      { label: 'Folder', value: s.cwd || '—' },
      { label: 'Next', value: s.nextRunAt ? new Date(s.nextRunAt).toLocaleString() : '—' },
      { label: 'Last', value: s.lastStatus ? `${s.lastStatus}${s.lastRunAt ? ` · ${new Date(s.lastRunAt).toLocaleString()}` : ''}` : 'never', ...(s.lastStatus === 'failed' ? { tone: 'error' } : s.lastStatus === 'succeeded' ? { tone: 'success' } : {}) },
    ];
    if (s.lastError) rows.push({ label: 'Error', value: s.lastError, tone: 'error' });
    if (s.lastOutput) rows.push({ label: 'Output', value: s.lastOutput.replace(/\s+/g, ' ').slice(0, 180) });
    const actions = [
      { label: 'Run now', command: 'scheduler_run', args: s.id, variant: 'outline' },
      { label: s.paused ? 'Resume' : 'Pause', command: s.paused ? 'scheduler_resume' : 'scheduler_pause', args: s.id, variant: 'ghost' },
      { label: 'Delete', command: 'scheduler_delete', args: s.id, variant: 'ghost', confirm: `Delete ${s.name || s.id}?` },
    ];
    blocks.push({
      component: 'section',
      props: {
        title: s.name || s.id,
        ...(s.paused ? {} : { count: 1 }),
        blocks: [
          { component: 'kv', props: { rows } },
          { component: 'actions', props: { actions } },
        ],
      },
    });
  }
  blocks.push({ component: 'actions', props: { actions: [{ label: 'Refresh', command: 'scheduler_refresh', variant: 'ghost' }] } });
  return blocks.slice(0, 80);
};

export default async function activate(api) {
  let disposed = false;
  let registered = false;
  let publishing = null;
  let lastJson = '';

  const publish = async () => {
    if (disposed) return;
    if (publishing) return publishing;
    publishing = (async () => {
      try {
        const schedules = await readSchedules();
        const blocks = buildBlocks(schedules, null);
        const json = JSON.stringify(blocks);
        if (json === lastJson && registered) return;
        lastJson = json;
        const attention = schedules.some((s) => s.lastStatus === 'failed') ? 'error' : null;
        const fields = {
          title: 'Scheduler', icon: 'time',
          ...(schedules.length > 0 ? { badge: `${schedules.length} job${schedules.length === 1 ? '' : 's'}` } : { badge: 'none' }),
          ...(attention ? { attention } : { attention: null }),
        };
        if (!registered) {
          await api.ui.panel.register({ id: PANEL_ID, ...fields, body: { blocks } });
          registered = true;
        } else {
          await api.ui.panel.update(PANEL_ID, { ...fields, body: { blocks } });
        }
      } catch (error) {
        await api.ui.panel.update(PANEL_ID, { body: { blocks: buildBlocks([], String(error?.message ?? error)) } }).catch(() => {});
      } finally {
        publishing = null;
      }
    })();
    return publishing;
  };

  const withSchedules = async (fn) => {
    const schedules = await readSchedules();
    const result = await fn(schedules);
    await writeSchedules(schedules);
    await publish();
    return result;
  };

  const find = (schedules, id) => {
    const schedule = schedules.find((s) => s.id === id);
    if (!schedule) throw new Error(`Schedule not found: ${id}`);
    return schedule;
  };

  const execute = async (schedule) => {
    const started = await readSchedules();
    const target = started.find((s) => s.id === schedule.id);
    if (!target) return;
    target.lastRunAt = Date.now();
    target.lastStatus = 'running';
    target.lastError = null;
    target.nextRunAt = computeNextRun(target);
    target.updatedAt = Date.now();
    await writeSchedules(started);
    const run = await runHeadlessPi(schedule);
    if (disposed) return;
    const current = (await readSchedules()).find((s) => s.id === schedule.id);
    if (!current) return;
    current.lastStatus = run.status;
    current.lastOutput = run.output;
    current.lastError = run.error;
    current.updatedAt = Date.now();
    await writeSchedules((await readSchedules()).map((s) => (s.id === current.id ? current : s)));
    await publish();
  };

  await publish();
  await api.commands.register('scheduler_refresh', async () => { await publish(); return { ok: true }; });
  await api.commands.register('scheduler_run', async (args) => {
    const id = String(args ?? '').trim();
    const schedule = await withSchedules((schedules) => {
      const target = find(schedules, id);
      target.lastRunAt = Date.now();
      target.lastStatus = 'queued';
      target.lastError = null;
      target.updatedAt = Date.now();
      return structuredClone(target);
    });
    void execute(schedule);
    return { ok: true, started: true };
  });
  await api.commands.register('scheduler_pause', async (args) => withSchedules((schedules) => {
    const target = find(schedules, String(args ?? '').trim());
    target.paused = true;
    target.nextRunAt = null;
    target.updatedAt = Date.now();
    return { ok: true };
  }));
  await api.commands.register('scheduler_resume', async (args) => withSchedules((schedules) => {
    const target = find(schedules, String(args ?? '').trim());
    target.paused = false;
    target.nextRunAt = computeNextRun(target);
    target.updatedAt = Date.now();
    return { ok: true };
  }));
  await api.commands.register('scheduler_delete', async (args) => withSchedules((schedules) => {
    const id = String(args ?? '').trim();
    const index = schedules.findIndex((s) => s.id === id);
    if (index === -1) throw new Error(`Schedule not found: ${id}`);
    schedules.splice(index, 1);
    return { ok: true };
  }));

  const running = new Set();
  const tick = async () => {
    if (disposed) return;
    try {
      const schedules = await readSchedules();
      const now = Date.now();
      let changed = false;
      for (const schedule of schedules) {
        if (schedule.paused || running.has(schedule.id)) continue;
        if (typeof schedule.nextRunAt !== 'number') {
          schedule.nextRunAt = computeNextRun(schedule, now);
          changed = true;
        }
        if (schedule.nextRunAt !== null && schedule.nextRunAt <= now) {
          running.add(schedule.id);
          changed = true;
          schedule.lastRunAt = now;
          schedule.lastStatus = 'running';
          schedule.lastError = null;
          schedule.nextRunAt = computeNextRun(schedule, now);
          schedule.updatedAt = now;
          const copy = structuredClone(schedule);
          queueMicrotask(() => { void execute(copy).finally(() => running.delete(copy.id)); });
        }
      }
      if (changed) {
        await writeSchedules(schedules);
        await publish();
      }
    } catch {}
  };
  const timer = setInterval(() => { void tick(); }, TICK_MS);
  timer.unref?.();
  void tick();

  return async () => {
    disposed = true;
    clearInterval(timer);
  };
}
