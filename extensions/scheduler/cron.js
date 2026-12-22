// Dependency-free 5-field cron expressions with IANA timezone support.
//
// Supported syntax:
//   minute hour day-of-month month day-of-week
//   - `*`, comma lists, inclusive ranges (`1-5`), and steps (`*/15`, `1-10/2`,
//     `5/15` meaning 5 through the field maximum).
//   - month names JAN-DEC and day names SUN-SAT (case-insensitive); numeric
//     day-of-week 0 and 7 both mean Sunday.
//   - day-of-month and day-of-week use standard cron semantics: when both are
//     restricted (neither is literally `*`), a day matches if EITHER matches.
//   - `@daily`-style macros, 6-field seconds, `?`, `L`, `W`, `#`, and
//     descending ranges are rejected.
//
// Timezone rules:
//   - An omitted timezone means UTC. A supplied timezone must be a valid IANA
//     zone name (`America/New_York`, `UTC`, ...), validated through Intl.
//   - A scheduled local wall time that does not exist because of a spring
//     DST gap is skipped.
//   - An ambiguous local wall time during a fall DST overlap is returned at
//     its earliest instant after the requested time. As a result, a wall time
//     that occurs twice can run twice (once per occurrence) when advanced
//     minute by minute across the repeated hour.
//   - Since cron has minute resolution, the day-of-week is the local calendar
//     weekday for the matched local date.

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

// Leap day can be up to 8 years away (2096 -> 2104). 20 years leaves room
// for any valid Gregorian schedule while still ending impossible expressions.
const MAX_SEARCH_DAYS = 366 * 20;
const MAX_EXPRESSION_LENGTH = 256;
const MAX_TIMEZONE_LENGTH = 128;
const TIMEZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z][A-Za-z0-9_+-]*)*$/;

const MONTH_NAMES = new Map([
  ['JAN', 1], ['FEB', 2], ['MAR', 3], ['APR', 4], ['MAY', 5], ['JUN', 6],
  ['JUL', 7], ['AUG', 8], ['SEP', 9], ['OCT', 10], ['NOV', 11], ['DEC', 12],
]);

const WEEKDAY_NAMES = new Map([
  ['SUN', 0], ['MON', 1], ['TUE', 2], ['WED', 3], ['THU', 4], ['FRI', 5], ['SAT', 6],
]);

export class CronValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CronValidationError';
    this.code = code;
  }
}

const failExpression = (message) => {
  throw new CronValidationError('INVALID_CRON_EXPRESSION', message);
};

const failTimezone = (message) => {
  throw new CronValidationError('INVALID_TIMEZONE', message);
};

const FIELD_SPECS = {
  minute: { min: 0, max: 59 },
  hour: { min: 0, max: 23 },
  dayOfMonth: { min: 1, max: 31 },
  month: { min: 1, max: 12, names: MONTH_NAMES },
  dayOfWeek: { min: 0, max: 7, names: WEEKDAY_NAMES, normalize: (value) => (value === 7 ? 0 : value) },
};

const parseFieldValue = (raw, spec, field) => {
  if (raw.length === 0) failExpression(`${field} has an empty value`);
  if (/^\d+$/.test(raw)) {
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max) {
      failExpression(`${field} value ${raw} is out of range`);
    }
    return value;
  }
  const named = spec.names?.get(raw.toUpperCase());
  if (named === undefined) failExpression(`${field} value ${raw} is invalid`);
  return named;
};

const parseField = (raw, spec, field) => {
  if (typeof raw !== 'string' || raw.length === 0) failExpression(`${field} is missing`);
  const segments = raw.split(',');
  const values = new Set();
  for (const segment of segments) {
    if (segment.length === 0) failExpression(`${field} has an empty list item`);
    const parts = segment.split('/');
    if (parts.length > 2) failExpression(`${field} has too many step separators`);
    const base = parts[0];
    let step = 1;
    if (parts.length === 2) {
      const stepText = parts[1];
      if (!/^\d+$/.test(stepText)) failExpression(`${field} step ${stepText} is invalid`);
      step = Number(stepText);
      if (!Number.isSafeInteger(step) || step <= 0) failExpression(`${field} step must be a positive integer`);
    }

    let start;
    let end;
    if (base === '*') {
      start = spec.min;
      end = spec.max;
    } else if (base.includes('-')) {
      const rangeParts = base.split('-');
      if (rangeParts.length !== 2 || rangeParts[0].length === 0 || rangeParts[1].length === 0) {
        failExpression(`${field} range ${base} is invalid`);
      }
      start = parseFieldValue(rangeParts[0], spec, field);
      end = parseFieldValue(rangeParts[1], spec, field);
      if (start > end) failExpression(`${field} range ${base} is descending`);
    } else {
      start = parseFieldValue(base, spec, field);
      // `5/15` means from 5 through the field maximum every 15. Without a
      // step a single value matches only itself.
      end = parts.length === 2 ? spec.max : start;
    }

    for (let value = start; value <= end; value += step) {
      values.add(spec.normalize ? spec.normalize(value) : value);
    }
  }
  if (values.size === 0) failExpression(`${field} matches no values`);
  return Object.freeze([...values].sort((a, b) => a - b));
};

/**
 * Parse a 5-field cron expression into ordered value arrays. Throws
 * `CronValidationError` with code `INVALID_CRON_EXPRESSION` when unsupported
 * or invalid.
 */
export const parseCronExpression = (expression) => {
  if (typeof expression !== 'string') failExpression('cron expression must be a string');
  const trimmed = expression.trim();
  if (trimmed.length === 0) failExpression('cron expression is empty');
  if (trimmed.length > MAX_EXPRESSION_LENGTH) failExpression('cron expression is too long');
  if (trimmed.startsWith('@')) failExpression('cron macros are not supported');
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) failExpression('cron expression must have 5 fields');

  const [minuteRaw, hourRaw, dayOfMonthRaw, monthRaw, dayOfWeekRaw] = fields;
  return Object.freeze({
    expression: fields.join(' '),
    minutes: parseField(minuteRaw, FIELD_SPECS.minute, 'minute'),
    hours: parseField(hourRaw, FIELD_SPECS.hour, 'hour'),
    daysOfMonth: parseField(dayOfMonthRaw, FIELD_SPECS.dayOfMonth, 'day-of-month'),
    months: parseField(monthRaw, FIELD_SPECS.month, 'month'),
    daysOfWeek: parseField(dayOfWeekRaw, FIELD_SPECS.dayOfWeek, 'day-of-week'),
    dayOfMonthWildcard: dayOfMonthRaw === '*',
    dayOfWeekWildcard: dayOfWeekRaw === '*',
  });
};

const formatters = new Map();

const formatterFor = (timezone) => {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
};

/**
 * Validate and normalize an IANA timezone name. Throws `CronValidationError`
 * with code `INVALID_TIMEZONE` when it is not a supported zone.
 */
export const validateTimeZone = (timezone) => {
  if (typeof timezone !== 'string') failTimezone('timezone must be a string');
  const trimmed = timezone.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TIMEZONE_LENGTH || !TIMEZONE_PATTERN.test(trimmed)) {
    failTimezone('timezone is not a valid IANA zone');
  }
  try {
    formatterFor(trimmed);
  } catch {
    failTimezone('timezone is not a valid IANA zone');
  }
  return trimmed;
};

const localPartsAt = (ms, timezone) => {
  const parts = formatterFor(timezone).formatToParts(new Date(ms));
  const parsed = {};
  for (const part of parts) {
    if (part.type === 'year' || part.type === 'month' || part.type === 'day'
      || part.type === 'hour' || part.type === 'minute' || part.type === 'second') {
      parsed[part.type] = Number(part.value);
    }
  }
  return parsed;
};

const localAsUtcMs = (parts) => Date.UTC(
  parts.year,
  parts.month - 1,
  parts.day,
  parts.hour,
  parts.minute,
  parts.second,
);

const offsetAt = (ms, timezone) => localAsUtcMs(localPartsAt(ms, timezone)) - ms;

// All UTC instants whose local wall clock in `timezone` is the requested
// date/time. Zero instants means the local time is inside a spring DST gap;
// two means it is inside a fall DST overlap.
const resolveLocalToUtc = (year, month, day, hour, minute, timezone) => {
  const base = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const offsets = new Set();
  for (const delta of [-15 * HOUR_MS, 0, 15 * HOUR_MS]) {
    offsets.add(offsetAt(base + delta, timezone));
  }
  const instants = [];
  for (const offset of offsets) {
    const instant = base - offset;
    const parts = localPartsAt(instant, timezone);
    if (parts.year === year && parts.month === month && parts.day === day
      && parts.hour === hour && parts.minute === minute && parts.second === 0) {
      instants.push(instant);
    }
  }
  return [...new Set(instants)].sort((a, b) => a - b);
};

// Offsets in effect around a local calendar date, used only to bound how far
// back a fall-back overlap can repeat an earlier wall time.
const offsetsForLocalDate = (year, month, day, timezone) => {
  const dateBase = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const offsets = new Set();
  for (const deltaHours of [-16, -4, 8, 20, 32, 44]) {
    offsets.add(offsetAt(dateBase + deltaHours * HOUR_MS, timezone));
  }
  return offsets;
};

const matchesDay = (cron, dayOfMonth, dayOfWeek) => {
  const domMatches = cron.daysOfMonth.includes(dayOfMonth);
  const dowMatches = cron.daysOfWeek.includes(dayOfWeek);
  if (cron.dayOfMonthWildcard && cron.dayOfWeekWildcard) return true;
  if (cron.dayOfMonthWildcard) return dowMatches;
  if (cron.dayOfWeekWildcard) return domMatches;
  return domMatches || dowMatches;
};

/**
 * Next cron occurrence strictly after `afterMs` (epoch milliseconds).
 * Returns `null` when the expression cannot match within the search horizon
 * (for example a syntactically valid but impossible `0 0 31 2 *`).
 *
 * `cron` may be an expression string or the result of
 * `parseCronExpression`. Passing `timezone` not matching a previously parsed
 * expression's timezone is the caller's responsibility; `parseCronExpression`
 * itself is timezone-independent.
 */
export const nextCronRun = (cron, afterMs, { timezone = 'UTC' } = {}) => {
  const parsed = typeof cron === 'string' ? parseCronExpression(cron) : cron;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.minutes)) {
    failExpression('cron expression must be a string or parsed expression');
  }
  const zone = validateTimeZone(timezone);
  if (!Number.isFinite(afterMs)) throw new RangeError('afterMs must be a finite number');

  const after = afterMs;
  const afterParts = localPartsAt(after, zone);
  const startDateMs = Date.UTC(afterParts.year, afterParts.month - 1, afterParts.day, 0, 0, 0, 0);

  for (let dayOffset = 0; dayOffset < MAX_SEARCH_DAYS; dayOffset += 1) {
    const date = new Date(startDateMs + dayOffset * DAY_MS);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    const dayOfWeek = date.getUTCDay();
    if (!parsed.months.includes(month)) continue;
    if (!matchesDay(parsed, day, dayOfWeek)) continue;

    if (dayOffset === 0) {
      // On the starting local date iterate every matching wall time and keep
      // the earliest instant after `after`. This preserves chronological
      // order through a fall-back overlap: the repeated 01:30 can be later
      // than the first 01:45, but the second 01:45 is still later.
      const dateOffsets = offsetsForLocalDate(year, month, day, zone);
      const maxShiftMs = Math.max(...dateOffsets) - Math.min(...dateOffsets);
      const lookbackMinutes = Math.ceil(maxShiftMs / MINUTE_MS);
      const afterLocalMinutes = afterParts.hour * 60 + afterParts.minute;
      const lowerBoundMinutes = Math.max(0, afterLocalMinutes - lookbackMinutes);
      let best = null;
      for (const hour of parsed.hours) {
        for (const minute of parsed.minutes) {
          if (hour * 60 + minute < lowerBoundMinutes) continue;
          const instants = resolveLocalToUtc(year, month, day, hour, minute, zone);
          for (const instant of instants) {
            if (instant > after && (best === null || instant < best)) best = instant;
          }
        }
      }
      if (best !== null) return best;
      continue;
    }

    // On later local dates the first matching wall time has the earliest
    // instant on that date; a nonexistent spring-gap time yields none and is
    // skipped.
    for (const hour of parsed.hours) {
      for (const minute of parsed.minutes) {
        const instants = resolveLocalToUtc(year, month, day, hour, minute, zone);
        if (instants.length > 0) return instants[0];
      }
    }
  }
  return null;
};

/**
 * Exact cron equivalent for a simple `everyMs` interval, or `null` when the
 * interval cannot be represented exactly by a 5-field cron expression.
 * Only intervals that divide an hour/day evenly are representable.
 */
export const cronForEveryMs = (everyMs) => {
  if (!Number.isSafeInteger(everyMs) || everyMs <= 0) return null;
  if (everyMs % MINUTE_MS !== 0) return null;
  const totalMinutes = everyMs / MINUTE_MS;
  if (totalMinutes === 1) return '* * * * *';
  if (totalMinutes < 60 && 60 % totalMinutes === 0) return `*/${totalMinutes} * * * *`;
  if (totalMinutes % 60 !== 0) return null;
  const totalHours = totalMinutes / 60;
  if (totalHours === 1) return '0 * * * *';
  if (totalHours < 24 && 24 % totalHours === 0) return `0 */${totalHours} * * *`;
  if (totalHours === 24) return '0 0 * * *';
  return null;
};
