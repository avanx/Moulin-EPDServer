import type {
  AntigravityQuotaWindow,
  AntigravityUsage,
  WidgetDataContext,
} from "../../widget-runtime/src";

export interface AntigravityUsageData extends AntigravityUsage {
  _stale?: boolean;
}

export interface AntigravityUsageConfig {
  secret_id: string;
  cache_minutes: number;
  display_mode?: "used" | "remaining";
}

export async function fetchData(
  context: WidgetDataContext,
  config: AntigravityUsageConfig,
): Promise<AntigravityUsageData> {
  return context.services.cachedProvider(`antigravity:usage:${config.secret_id}`, {
    ttlSeconds: config.cache_minutes * 60,
    staleSeconds: 86400,
  }, () => context.services.antigravityUsage({ secretId: config.secret_id }));
}

function percent(value: unknown): string {
  const number = Number(value);
  const clamped = Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : 0;
  return clamped.toFixed(1);
}

function shortReset(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function windowPercent(window: AntigravityQuotaWindow | undefined, remaining: boolean): string {
  if (!window) return percent(remaining ? 100 : 0);
  return percent(remaining ? window.remainingPercent : window.usedPercent);
}

export function adaptData(data: AntigravityUsageData, config: Partial<AntigravityUsageConfig> = {}) {
  const remaining = config.display_mode === "remaining";
  return {
    modeLabel: remaining ? "LEFT" : "USED",
    geminiFiveHourPercent: windowPercent(data.gemini?.fiveHour, remaining),
    geminiFiveHourReset: shortReset(data.gemini?.fiveHour?.resetsAt),
    geminiWeeklyPercent: windowPercent(data.gemini?.weekly, remaining),
    geminiWeeklyReset: shortReset(data.gemini?.weekly?.resetsAt),
    claudeGptFiveHourPercent: windowPercent(data.claudeGpt?.fiveHour, remaining),
    claudeGptFiveHourReset: shortReset(data.claudeGpt?.fiveHour?.resetsAt),
    claudeGptWeeklyPercent: windowPercent(data.claudeGpt?.weekly, remaining),
    claudeGptWeeklyReset: shortReset(data.claudeGpt?.weekly?.resetsAt),
    staleMessage: data._stale ? "Token/API error · cached data" : "",
  };
}
