const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_SECONDS = 86_400;
const WEEK_SECONDS = 7 * DAY_SECONDS;

export const SILENT_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type SilentDayKey = (typeof SILENT_DAYS)[number];

export type SilentDayRule = {
  enabled: boolean;
  start: string;
  end: string;
  all_day?: boolean;
};

export type SilentWeeklySchedule = Record<SilentDayKey, SilentDayRule>;

export type SilentSchedule = {
  timezone: string;
  silentEnabled: boolean;
  silentStart: string;
  silentEnd: string;
  silentSchedule?: SilentWeeklySchedule | null;
};

const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

export function isValidTimeZone(value: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value });
    return value.length > 0 && value.length <= 64;
  } catch {
    return false;
  }
}

export function isValidClock(value: unknown): value is string {
  return typeof value === "string" && CLOCK.test(value);
}

export function parseClockMinutes(value: string): number | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function parseSilentWeeklySchedule(value: unknown): SilentWeeklySchedule | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid weekly silent schedule");
  }
  const raw = value as Record<string, unknown>;
  const result = {} as SilentWeeklySchedule;
  for (const day of SILENT_DAYS) {
    const entry = raw[day];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Missing silent schedule for ${day}`);
    }
    const item = entry as Record<string, unknown>;
    if (typeof item.enabled !== "boolean") {
      throw new Error(`Invalid enabled flag for ${day}`);
    }
    const allDay = item.all_day === undefined ? false : item.all_day;
    if (typeof allDay !== "boolean") {
      throw new Error(`Invalid all_day flag for ${day}`);
    }
    const start = String(item.start ?? "22:00");
    const end = String(item.end ?? "07:00");
    if (!isValidClock(start) || !isValidClock(end)) {
      throw new Error(`Invalid silent clock for ${day}`);
    }
    if (item.enabled && !allDay && start === end) {
      throw new Error(`Silent start and end cannot match for ${day}`);
    }
    result[day] = {
      enabled: item.enabled,
      start,
      end,
      ...(allDay ? { all_day: true } : {}),
    };
  }
  return result;
}

function zonedParts(
  date: Date,
  timeZone: string,
): { dayIndex: number; hour: number; minute: number; second: number } {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const bag: Record<string, string> = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== "literal") bag[part.type] = part.value;
    }
    const dayIndex = WEEKDAY_INDEX[bag.weekday ?? ""];
    if (dayIndex === undefined) throw new Error("Unknown weekday");
    return {
      dayIndex,
      hour: Number(bag.hour) % 24,
      minute: Number(bag.minute),
      second: Number(bag.second),
    };
  } catch {
    return {
      dayIndex: (date.getDay() + 6) % 7,
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds(),
    };
  }
}

function zonedWeekSeconds(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  return parts.dayIndex * DAY_SECONDS + parts.hour * 3600 + parts.minute * 60 + parts.second;
}

type Interval = { start: number; end: number };

function weeklySilentIntervals(schedule: SilentSchedule): Interval[] {
  if (!schedule.silentEnabled) return [];

  const raw: Interval[] = [];
  const weekly = schedule.silentSchedule;

  for (let dayIndex = 0; dayIndex < SILENT_DAYS.length; dayIndex++) {
    const dayKey = SILENT_DAYS[dayIndex]!;
    const rule: SilentDayRule = weekly
      ? weekly[dayKey]
      : { enabled: true, start: schedule.silentStart, end: schedule.silentEnd };
    if (!rule?.enabled) continue;

    const dayOffset = dayIndex * DAY_SECONDS;
    if (rule.all_day) {
      raw.push({ start: dayOffset, end: dayOffset + DAY_SECONDS });
      continue;
    }

    const startMin = parseClockMinutes(rule.start);
    const endMin = parseClockMinutes(rule.end);
    if (startMin === null || endMin === null || startMin === endMin) continue;

    const startSec = startMin * 60;
    const endSec = endMin * 60;
    if (startSec < endSec) {
      raw.push({ start: dayOffset + startSec, end: dayOffset + endSec });
    } else {
      raw.push({ start: dayOffset + startSec, end: dayOffset + DAY_SECONDS });
      const nextDayOffset = ((dayIndex + 1) % 7) * DAY_SECONDS;
      raw.push({ start: nextDayOffset, end: nextDayOffset + endSec });
    }
  }

  if (!raw.length) return [];
  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: Interval[] = [raw[0]!];
  for (let i = 1; i < raw.length; i++) {
    const current = raw[i]!;
    const last = merged[merged.length - 1]!;
    if (current.start <= last.end) {
      last.end = Math.max(last.end, current.end);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

export function isSilentAt(schedule: SilentSchedule, date = new Date()): boolean {
  const intervals = weeklySilentIntervals(schedule);
  if (!intervals.length) return false;
  const now = zonedWeekSeconds(date, schedule.timezone);
  return intervals.some((interval) => now >= interval.start && now < interval.end);
}

export function secondsUntilSilentEnd(schedule: SilentSchedule, date = new Date()): number {
  const intervals = weeklySilentIntervals(schedule);
  if (!intervals.length) return 0;
  if (intervals.length === 1 && intervals[0]!.start === 0 && intervals[0]!.end >= WEEK_SECONDS) {
    return DAY_SECONDS;
  }
  const now = zonedWeekSeconds(date, schedule.timezone);
  const active = intervals.find((interval) => now >= interval.start && now < interval.end);
  if (!active) return 0;
  if (active.end < WEEK_SECONDS) {
    return Math.max(1, active.end - now);
  }
  const wrapEnd = intervals[0]!.start === 0 ? intervals[0]!.end : 0;
  return Math.max(1, WEEK_SECONDS - now + wrapEnd);
}

export function msUntilNextRender(
  schedule: SilentSchedule & { refreshSeconds: number },
  date = new Date(),
): number {
  if (isSilentAt(schedule, date)) return secondsUntilSilentEnd(schedule, date) * 1000;
  const intervalMs = Math.max(2, schedule.refreshSeconds) * 1000;
  const nextDate = new Date(date.getTime() + intervalMs);
  if (isSilentAt(schedule, nextDate)) {
    return intervalMs + secondsUntilSilentEnd(schedule, nextDate) * 1000;
  }
  return intervalMs;
}
