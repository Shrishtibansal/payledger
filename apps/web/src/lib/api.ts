/** A tiny API client for the dashboard. Every call sends the session token. */
// Empty = same origin (dev proxy, Docker nginx). On Render: the API's public URL.
const BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/+$/, '');
const TOKEN_KEY = 'payledger.token';

export interface ApiErrorBody {
  type: string;
  code: string;
  message: string;
  param?: string;
  request_id: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
  }
}

export interface List<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
}

// sessionStorage, not localStorage: the session ends with the tab, and the token is never shared
// across tabs. (An httpOnly cookie would be safer still; see README limitations.)
export const session = {
  get: () => sessionStorage.getItem(TOKEN_KEY),
  set: (token: string) => sessionStorage.setItem(TOKEN_KEY, token),
  clear: () => sessionStorage.removeItem(TOKEN_KEY),
};

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  const token = session.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  const res = await fetch(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized();
    const body: ApiErrorBody = data?.error ?? {
      type: 'api_error',
      code: 'network',
      message: `Request failed (${res.status})`,
      request_id: '',
    };
    throw new ApiError(res.status, body);
  }
  return data as T;
}

/** A fresh Idempotency-Key for a money-moving action (one per click, reused on retry). */
export const newIdempotencyKey = () => crypto.randomUUID();

/** Builds a query string, skipping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const entries = Object.entries(params).filter(
    ([, v]) => v !== undefined && v !== null && v !== '',
  );
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : '';
}
