import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { nextCronRun, parseCronExpression, validateTimeZone } from './cron.js';

const DAY_NAMES = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};

export const dataDir = () => path.resolve(process.env.PICHAMBER_DATA_DIR || path.join(homedir(), '.config', 'pichamber'));
export const schedulesFile = () => path.join(dataDir(), 'app-extensions', 'scheduler', 'schedules.json');

export async function readSchedules() {
  try {
    const parsed = JSON.parse(await readFile(schedulesFile(), 'utf8'));
    return Array.isArray(parsed?.schedules) ? parsed.schedules : [];
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

export async function writeSchedules(schedules) {
  const file = schedulesFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, schedules }, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, file);
}

const parseTime = (text) => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) throw new Error(`Invalid time "${text}"; use HH:MM.`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error(`Invalid time "${text}".`);
  return { hour, minute };
};

const parseDays = (text) => {
  const norm = text.trim().toLowerCase();
  if (norm === 'daily' || norm === 'everyday' || norm === 'every day') return '*';
  if (norm === 'weekdays' || norm === 'weekday') return '1-5';
  if (norm === 'weekends' || norm === 'weekend') return '0,6';
  const nums = norm.split(',').map((name) => {
    const value = DAY_NAMES[name.trim()];
    if (value === undefined) throw new Error(`Invalid weekday "${name}".`);
    return String(value);
  });
  if (nums.length === 0) throw new Error(`Invalid days "${text}".`);
  return nums.join(',');
};

export function parseScheduleText(raw, timezone) {
  const source = String(raw ?? '').trim();
  if (!source) throw new Error('schedule is required.');
  if (/^every\b/i.test(source)) {
    const match = /^every\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i.exec(source);
    if (!match) throw new Error(`Unsupported interval "${source}"; use every 15m, every 2h, or every 1d.`);
    const unit = match[2].toLowerCase();
    const ms = Number(match[1]) * (unit.startsWith('m') ? 60_000 : unit.startsWith('h') ? 3_600_000 : 86_400_000);
    if (!Number.isSafeInteger(ms) || ms < 60_000) throw new Error('Minimum interval is 1 minute.');
    return { kind: 'every', everyMs: ms };
  }
  let expression = source;
  const sugar = /^([A-Za-z,\s]+?)\s+(\d{1,2}:\d{2})$/.exec(source);
  if (sugar) {
    const days = parseDays(sugar[1]);
    const { hour, minute } = parseTime(sugar[2]);
    expression = `${minute} ${hour} * * ${days}`;
  }
  const parsed = parseCronExpression(expression);
  const tz = timezone && String(timezone).trim() ? validateTimeZone(String(timezone).trim()) : undefined;
  return { kind: 'cron', expression: parsed.expression, ...(tz ? { timezone: tz } : {}) };
}

export function computeNextRun(schedule, nowMs = Date.now()) {
  if (schedule.paused) return null;
  const spec = schedule.spec || parseScheduleText(schedule.schedule, schedule.timezone);
  if (spec.kind === 'every') return nowMs + spec.everyMs;
  return nextCronRun(parseCronExpression(spec.expression), nowMs, { timezone: spec.timezone ?? 'UTC' });
}

export const formatSchedule = (s) => {
  const next = s.nextRunAt ? new Date(s.nextRunAt).toLocaleString() : '—';
  const last = s.lastStatus ? `${s.lastStatus}${s.lastError ? `: ${s.lastError}` : ''}` : 'never';
  return `${s.id} · ${s.paused ? 'paused' : 'active'} · ${s.name || '(unnamed)'} · ${s.schedule} · next ${next} · last ${last}\n  ${s.cwd}\n  ${String(s.prompt).replace(/\s+/g, ' ').slice(0, 160)}`;
};
