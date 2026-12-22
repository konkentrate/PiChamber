import { randomUUID } from 'node:crypto';

import { computeNextRun, formatSchedule, parseScheduleText, readSchedules, writeSchedules } from './schedule.js';

const resolveCwd = (raw, ctx) => {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim()) return ctx.cwd.trim();
  return process.cwd();
};

export const createSchedulerTools = ({ read = readSchedules, write = writeSchedules } = {}) => function schedulerTools(pi) {
  pi.registerTool({
    name: 'schedule_list',
    label: 'List schedules',
    description: 'List Scheduler jobs with ids, status, cadence, next/last run, folder, and prompt preview.',
    parameters: { type: 'object', properties: {} },
    async execute() {
      const schedules = await read();
      const text = schedules.length === 0 ? 'No schedules.' : schedules.map(formatSchedule).join('\n');
      return { content: [{ type: 'text', text }], details: { schedules } };
    },
  });

  pi.registerTool({
    name: 'schedule_create',
    label: 'Create schedule',
    description: 'Create a prompt that runs later in a new headless Pi session. schedule accepts "every 15m"/"every 2h", "daily 8:00", "weekdays 8:30", "weekends 10:00", "mon,wed 18:15", or a 5-field cron expression (UTC unless timezone is given). cwd defaults to this session folder.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Prompt to send on each run.' },
        schedule: { type: 'string', description: 'When to run.' },
        cwd: { type: 'string', description: 'Project folder; defaults to this session folder.' },
        name: { type: 'string', description: 'Optional short name.' },
        timezone: { type: 'string', description: 'IANA timezone for cron schedules.' },
      },
      required: ['prompt', 'schedule'],
    },
    async execute(_callId, params = {}, _signal, _onUpdate, ctx = {}) {
      const spec = parseScheduleText(params.schedule, params.timezone);
      const now = Date.now();
      const schedule = {
        id: randomUUID().replace(/-/g, '').slice(0, 12),
        name: typeof params.name === 'string' && params.name.trim() ? params.name.trim() : null,
        prompt: params.prompt,
        cwd: resolveCwd(params.cwd, ctx),
        schedule: String(params.schedule).trim(),
        spec,
        paused: false,
        nextRunAt: null,
        lastRunAt: null,
        lastStatus: null,
        lastOutput: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      schedule.nextRunAt = computeNextRun(schedule, now);
      await write([...(await read()), schedule]);
      return { content: [{ type: 'text', text: `Created schedule:\n${formatSchedule(schedule)}` }], details: { schedule } };
    },
  });

  pi.registerTool({
    name: 'schedule_update',
    label: 'Update schedule',
    description: 'Update a schedule by id: prompt, schedule expression, folder, name, or paused (true/false).',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        prompt: { type: 'string' },
        schedule: { type: 'string' },
        cwd: { type: 'string' },
        name: { type: 'string' },
        timezone: { type: 'string' },
        paused: { type: 'boolean' },
      },
      required: ['id'],
    },
    async execute(_callId, params = {}, _signal, _onUpdate, ctx = {}) {
      const schedules = await read();
      const schedule = schedules.find((s) => s.id === params.id);
      if (!schedule) throw new Error(`Schedule not found: ${params.id}`);
      if (params.name !== undefined) schedule.name = params.name;
      if (params.prompt !== undefined) schedule.prompt = params.prompt;
      if (params.cwd !== undefined) schedule.cwd = resolveCwd(params.cwd, ctx);
      if (params.schedule !== undefined) {
        schedule.schedule = String(params.schedule).trim();
        schedule.spec = parseScheduleText(schedule.schedule, params.timezone ?? schedule.spec?.timezone);
      }
      if (params.paused !== undefined) schedule.paused = params.paused === true;
      schedule.updatedAt = Date.now();
      schedule.nextRunAt = schedule.paused ? null : computeNextRun(schedule);
      await write(schedules);
      return { content: [{ type: 'text', text: `Updated schedule:\n${formatSchedule(schedule)}` }], details: { schedule } };
    },
  });

  pi.registerTool({
    name: 'schedule_delete',
    label: 'Delete schedule',
    description: 'Delete a schedule by id.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    async execute(_callId, params = {}) {
      const schedules = await read();
      const next = schedules.filter((s) => s.id !== params.id);
      if (next.length === schedules.length) throw new Error(`Schedule not found: ${params.id}`);
      await write(next);
      return { content: [{ type: 'text', text: `Deleted schedule ${params.id}.` }] };
    },
  });

  pi.on('session_start', () => {
    try {
      const active = pi.getActiveTools();
      const names = ['schedule_list', 'schedule_create', 'schedule_update', 'schedule_delete'];
      const missing = names.filter((name) => !active.includes(name));
      if (missing.length > 0) pi.setActiveTools([...active, ...missing]);
    } catch {}
  });
};

export default createSchedulerTools();
