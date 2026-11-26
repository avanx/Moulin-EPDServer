import { randomBytes } from "node:crypto";

const CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const CLIENT_SECRET = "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";
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REDIRECT_URI = "http://127.0.0.1:8080/callback";
const SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
].join(" ");
const CLOUDCODE_BASE_URLS = [
  "https://daily-cloudcode-pa.googleapis.com",
  "https://cloudcode-pa.googleapis.com",
] as const;
const USER_AGENT = "antigravity/hub/2.24.0 linux/amd64";
const CLOUDCODE_METADATA = {
  ideType: "ANTIGRAVITY",
  platform: "PLATFORM_UNSPECIFIED",
  pluginType: "GEMINI",
};
const REFRESH_BUFFER_MS = 60_000;
const PENDING_TTL_MS = 600_000;

export interface AntigravityOAuthCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface AntigravityQuotaWindow {
  usedPercent: number;
  remainingPercent: number;
  resetsAt: string | null;
}

export interface AntigravityModelGroupUsage {
  fiveHour: AntigravityQuotaWindow;
  weekly: AntigravityQuotaWindow;
}

export interface AntigravityUsage {
  gemini: AntigravityModelGroupUsage;
  claudeGpt: AntigravityModelGroupUsage;
}

export class AntigravityAuthError extends Error {
  constructor(message = "TOKEN_EXPIRED") {
    super(message);
    this.name = "AntigravityAuthError";
  }
}

interface PendingAuthorization {
  expiresAt: number;
}

const pendingAuthorizations = new Map<string, PendingAuthorization>();

function prunePendingAuthorizations(now = Date.now()): void {
  for (const [state, pending] of pendingAuthorizations) {
    if (pending.expiresAt <= now) pendingAuthorizations.delete(state);
  }
}

export function serializeAntigravityOAuthCredentials(credentials: AntigravityOAuthCredentials): string {
  return JSON.stringify({
    accessToken: credentials.accessToken,
    refreshToken: credentials.refreshToken,
    expiresAt: credentials.expiresAt,
  });
}

export function parseAntigravityOAuthCredentials(value: string): AntigravityOAuthCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Antigravity credentials must be JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Antigravity credentials must be a JSON object");
  }
  const record = parsed as Record<string, unknown>;
  const refreshToken = String(record.refreshToken ?? record.refresh_token ?? "").trim();
  const accessToken = String(record.accessToken ?? record.access_token ?? "").trim();
  const rawExpiresAt = Number(record.expiresAt ?? record.expires_at ?? 0);
  if (!refreshToken) throw new Error("Antigravity credentials must include refreshToken");
  const expiresAt = Number.isFinite(rawExpiresAt)
    ? rawExpiresAt > 0 && rawExpiresAt < 1e12
      ? rawExpiresAt * 1000
      : rawExpiresAt
    : 0;
  return {
    accessToken,
    refreshToken,
    expiresAt,
  };
}

export function antigravityTokenNeedsRefresh(
  credentials: AntigravityOAuthCredentials,
  now = Date.now(),
): boolean {
  return !credentials.accessToken || now >= credentials.expiresAt - REFRESH_BUFFER_MS;
}

export function createAntigravityAuthorization(): { authorizationUrl: string; state: string } {
  prunePendingAuthorizations();
  const state = randomBytes(16).toString("hex");
  pendingAuthorizations.set(state, { expiresAt: Date.now() + PENDING_TTL_MS });
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return { authorizationUrl: `${AUTHORIZE_URL}?${params.toString()}`, state };
}

function authorizationCodeFromCallback(callbackUrl: string, expectedState: string): string {
  let url: URL;
  try {
    url = new URL(callbackUrl.trim());
  } catch {
    throw new Error("Callback URL is invalid");
  }
  const error = url.searchParams.get("error")?.trim();
  if (error) {
    throw new Error(`Google authorization error: ${error}`);
  }
  const returnedState = url.searchParams.get("state")?.trim();
  if (!returnedState || returnedState !== expectedState) {
    throw new Error("Authorization state does not match. Start again.");
  }
  const code = url.searchParams.get("code")?.trim();
  if (!code) {
    throw new Error("Authorization code is missing from the callback URL");
  }
  return code;
}

async function readTokenResponse(response: Response, failureLabel: string): Promise<Record<string, unknown>> {
  if (response.status === 401 || response.status === 403) throw new AntigravityAuthError();
  const text = await response.text();
  if (!response.ok) {
    if (response.status === 400 && text.includes("invalid_grant")) throw new AntigravityAuthError();
    throw new Error(`${failureLabel} (${response.status})`);
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${failureLabel} returned an invalid response`);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AntigravityAuthError || (error instanceof Error && error.message.startsWith(failureLabel))) {
      throw error;
    }
    throw new Error(`${failureLabel} returned an invalid response`);
  }
}

function credentialsFromToken(
  data: Record<string, unknown>,
  previous?: AntigravityOAuthCredentials,
): AntigravityOAuthCredentials {
  const accessToken = String(data.access_token ?? "").trim();
  const refreshToken = String(data.refresh_token ?? previous?.refreshToken ?? "").trim();
  const expiresIn = Number(data.expires_in ?? 3600);
  if (!accessToken || !refreshToken) {
    throw new Error("Antigravity token response is missing credentials");
  }
  return {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000,
  };
}

export async function exchangeAntigravityAuthorization(callbackUrl: string, state: string): Promise<string> {
  prunePendingAuthorizations();
  const pending = pendingAuthorizations.get(state);
  if (!pending) throw new Error("Antigravity authorization expired. Start again.");
  const code = authorizationCodeFromCallback(callbackUrl, state);
  pendingAuthorizations.delete(state);
  try {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        code,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: REDIRECT_URI,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await readTokenResponse(response, "Antigravity token exchange failed");
    return serializeAntigravityOAuthCredentials(credentialsFromToken(data));
  } catch (error) {
    if (error instanceof AntigravityAuthError) {
      throw new Error("Antigravity authorization was rejected. Start again.");
    }
    throw error;
  }
}

export async function refreshAntigravityAccessToken(
  credentials: AntigravityOAuthCredentials,
): Promise<AntigravityOAuthCredentials> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      refresh_token: credentials.refreshToken,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await readTokenResponse(response, "Antigravity token refresh failed");
  return credentialsFromToken(data, credentials);
}

async function cloudCodePost(
  baseUrl: string,
  accessToken: string,
  endpoint: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401 || response.status === 403) throw new AntigravityAuthError();
  if (!response.ok) throw new Error(`Antigravity API request failed (${response.status})`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Antigravity API response is not JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Antigravity API response is invalid");
  }
  return payload as Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function quotaWindowFromRecord(record: Record<string, unknown>): AntigravityQuotaWindow | undefined {
  let remainingFraction: number | undefined;
  if (record.remainingFraction !== undefined && record.remainingFraction !== null) {
    const parsed = Number(record.remainingFraction);
    if (Number.isFinite(parsed)) remainingFraction = parsed;
  } else if (record.usedFraction !== undefined && record.usedFraction !== null) {
    const parsed = Number(record.usedFraction);
    if (Number.isFinite(parsed)) remainingFraction = 1 - parsed;
  } else if (record.remainingPercent !== undefined && record.remainingPercent !== null) {
    const parsed = Number(record.remainingPercent);
    if (Number.isFinite(parsed)) remainingFraction = parsed / 100;
  } else if (record.usedPercent !== undefined && record.usedPercent !== null) {
    const parsed = Number(record.usedPercent);
    if (Number.isFinite(parsed)) remainingFraction = 1 - parsed / 100;
  }
  if (remainingFraction === undefined) return undefined;
  const clamped = Math.min(1, Math.max(0, remainingFraction));
  const rawReset = record.resetTime ?? record.resetsAt ?? record.resetDate;
  const resetsAt = typeof rawReset === "string" && rawReset.trim() ? rawReset.trim() : null;
  return {
    usedPercent: Math.round((1 - clamped) * 1000) / 10,
    remainingPercent: Math.round(clamped * 1000) / 10,
    resetsAt,
  };
}

function emptyWindow(): AntigravityQuotaWindow {
  return { usedPercent: 0, remainingPercent: 100, resetsAt: null };
}

type GroupKey = "gemini" | "claudeGpt";
type WindowKey = "fiveHour" | "weekly";

interface PartialUsage {
  gemini: { fiveHour?: AntigravityQuotaWindow; weekly?: AntigravityQuotaWindow };
  claudeGpt: { fiveHour?: AntigravityQuotaWindow; weekly?: AntigravityQuotaWindow };
}

function classifyGroup(...texts: Array<unknown>): GroupKey | undefined {
  const joined = texts
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ")
    .toLowerCase();
  if (!joined) return undefined;
  if (joined.includes("claude") || joined.includes("gpt") || /\b3p\b/.test(joined) || joined.includes("3p-") || joined.includes("third")) {
    return "claudeGpt";
  }
  if (joined.includes("gemini")) {
    return "gemini";
  }
  return undefined;
}

function classifyWindow(...texts: Array<unknown>): WindowKey | undefined {
  const joined = texts
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ")
    .toLowerCase();
  if (!joined) return undefined;
  if (joined.includes("week") || joined.includes("7d") || joined.includes("7-day") || joined.includes("7 day")) {
    return "weekly";
  }
  if (joined.includes("5h") || joined.includes("5-hour") || joined.includes("5 hour") || joined.includes("five_hour") || joined.includes("fivehour")) {
    return "fiveHour";
  }
  return undefined;
}

function mergeMoreConstrained(
  existing: AntigravityQuotaWindow | undefined,
  candidate: AntigravityQuotaWindow,
): AntigravityQuotaWindow {
  if (!existing) return candidate;
  if (candidate.usedPercent > existing.usedPercent) return candidate;
  if (candidate.usedPercent === existing.usedPercent && !existing.resetsAt && candidate.resetsAt) {
    return candidate;
  }
  return existing;
}

export function parseQuotaSummaryResponse(payload: Record<string, unknown>, target: PartialUsage): boolean {
  const root = asRecord(payload.response) ?? payload;
  const groups = Array.isArray(root.groups) ? root.groups : [];
  let matched = false;

  const consumeBucket = (bucket: Record<string, unknown>, groupHint?: GroupKey) => {
    const bucketId = bucket.bucketId ?? bucket.id;
    const displayName = bucket.displayName ?? bucket.label ?? bucket.name;
    const windowField = bucket.window ?? bucket.windowType ?? bucket.period;
    const group = classifyGroup(bucketId, displayName) ?? groupHint;
    const windowKey = classifyWindow(bucketId, windowField, displayName);
    const quota = quotaWindowFromRecord(asRecord(bucket.quotaInfo) ?? bucket);
    if (!group || !windowKey || !quota) return;
    target[group][windowKey] = mergeMoreConstrained(target[group][windowKey], quota);
    matched = true;
  };

  for (const item of groups) {
    const groupRecord = asRecord(item);
    if (!groupRecord) continue;
    const groupHint = classifyGroup(groupRecord.groupId, groupRecord.id, groupRecord.displayName, groupRecord.name);
    const buckets = Array.isArray(groupRecord.buckets) ? groupRecord.buckets : [];
    for (const rawBucket of buckets) {
      const bucket = asRecord(rawBucket);
      if (bucket) consumeBucket(bucket, groupHint);
    }
  }

  const topBuckets = Array.isArray(root.buckets) ? root.buckets : [];
  for (const rawBucket of topBuckets) {
    const bucket = asRecord(rawBucket);
    if (bucket) consumeBucket(bucket);
  }

  return matched;
}

function isInternalModel(modelId: string): boolean {
  return modelId.startsWith("chat_")
    || modelId.startsWith("tab_")
    || modelId.includes("image")
    || modelId.startsWith("rev")
    || modelId.includes("mquery")
    || modelId.includes("lite");
}

export function parseAvailableModelsResponse(payload: Record<string, unknown>, target: PartialUsage): boolean {
  const rawModels = asRecord(payload.models);
  if (!rawModels) return false;
  const collected: PartialUsage = { gemini: {}, claudeGpt: {} };
  let matched = false;

  for (const [modelId, rawInfo] of Object.entries(rawModels)) {
    if (isInternalModel(modelId)) continue;
    const info = asRecord(rawInfo);
    if (!info) continue;
    const group = classifyGroup(modelId, info.label, info.displayName);
    if (!group) continue;

    const fiveHourRecord = asRecord(info.quotaInfo);
    if (fiveHourRecord) {
      const quota = quotaWindowFromRecord(fiveHourRecord);
      if (quota) {
        collected[group].fiveHour = mergeMoreConstrained(collected[group].fiveHour, quota);
      }
    }

    const weeklyRecord = asRecord(info.weeklyQuotaInfo);
    if (weeklyRecord) {
      const quota = quotaWindowFromRecord(weeklyRecord);
      if (quota) {
        collected[group].weekly = mergeMoreConstrained(collected[group].weekly, quota);
      }
    }
  }

  for (const group of ["gemini", "claudeGpt"] as const) {
    if (!target[group].fiveHour && collected[group].fiveHour) {
      target[group].fiveHour = collected[group].fiveHour;
      matched = true;
    }
    if (!target[group].weekly && collected[group].weekly) {
      target[group].weekly = collected[group].weekly;
      matched = true;
    }
  }

  return matched;
}

function isComplete(usage: PartialUsage): boolean {
  return Boolean(
    usage.gemini.fiveHour
    && usage.gemini.weekly
    && usage.claudeGpt.fiveHour
    && usage.claudeGpt.weekly,
  );
}

function extractProjectId(assistData: Record<string, unknown>): string | undefined {
  const projectField = assistData.cloudaicompanionProject;
  if (typeof projectField === "string" && projectField.trim()) {
    return projectField.trim();
  }
  const projectRecord = asRecord(projectField);
  if (projectRecord && typeof projectRecord.id === "string" && projectRecord.id.trim()) {
    return projectRecord.id.trim();
  }
  return undefined;
}

export async function fetchAntigravityUsage(accessToken: string): Promise<AntigravityUsage> {
  if (!accessToken) throw new Error("Antigravity access token is missing");

  let baseUrl: string = CLOUDCODE_BASE_URLS[0];
  let projectId: string | undefined;
  let lastError: unknown;

  for (const candidate of CLOUDCODE_BASE_URLS) {
    try {
      const assistData = await cloudCodePost(candidate, accessToken, "/v1internal:loadCodeAssist", {
        metadata: CLOUDCODE_METADATA,
      });
      baseUrl = candidate;
      projectId = extractProjectId(assistData);
      lastError = undefined;
      break;
    } catch (error) {
      if (error instanceof AntigravityAuthError) throw error;
      lastError = error;
    }
  }
  if (lastError) throw lastError;

  const body = projectId ? { project: projectId } : {};
  const result: PartialUsage = { gemini: {}, claudeGpt: {} };
  let fetchedAny = false;

  // 1. Primary: retrieveUserQuotaSummary returns grouped 5-hour & weekly buckets.
  try {
    const summaryData = await cloudCodePost(baseUrl, accessToken, "/v1internal:retrieveUserQuotaSummary", body);
    if (parseQuotaSummaryResponse(summaryData, result)) fetchedAny = true;
  } catch (error) {
    if (error instanceof AntigravityAuthError) throw error;
    lastError = error;
  }

  // 2. Merge / fallback: fetchAvailableModels carries per-model quotaInfo (5h) and weeklyQuotaInfo (weekly).
  if (!isComplete(result)) {
    try {
      const modelsData = await cloudCodePost(baseUrl, accessToken, "/v1internal:fetchAvailableModels", body);
      if (parseAvailableModelsResponse(modelsData, result)) fetchedAny = true;
    } catch (error) {
      if (error instanceof AntigravityAuthError) throw error;
      if (!fetchedAny) lastError = error;
    }
  }

  if (!fetchedAny && lastError) throw lastError;

  return {
    gemini: {
      fiveHour: result.gemini.fiveHour ?? emptyWindow(),
      weekly: result.gemini.weekly ?? emptyWindow(),
    },
    claudeGpt: {
      fiveHour: result.claudeGpt.fiveHour ?? emptyWindow(),
      weekly: result.claudeGpt.weekly ?? emptyWindow(),
    },
  };
}
