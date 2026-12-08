import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';

/**
 * Loads `path` (null = don't load yet) and exposes data, error, loading and reload().
 * `loading` is derived (the settled result belongs to an older path/version), so the effect
 * only sets state when the request settles. The previous data stays visible while reloading.
 */
export function useApi<T>(path: string | null) {
  const [version, setVersion] = useState(0);
  const key = path === null ? null : `${version}:${path}`;
  const [result, setResult] = useState<{
    key: string | null;
    data: T | null;
    error: ApiError | null;
  }>({
    key: null,
    data: null,
    error: null,
  });

  useEffect(() => {
    if (path === null || key === null) return;
    let cancelled = false;
    api<T>(path)
      .then((data) => !cancelled && setResult({ key, data, error: null }))
      .catch((e: unknown) => {
        if (cancelled) return;
        const error =
          e instanceof ApiError
            ? e
            : new ApiError(0, {
                type: 'api_error',
                code: 'network',
                message: String(e),
                request_id: '',
              });
        setResult((r) => ({ key, data: r.data, error }));
      });
    return () => {
      cancelled = true;
    };
  }, [path, key]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return {
    data: result.data,
    error: result.error,
    loading: key !== null && result.key !== key,
    reload,
  };
}

/** Cursor pagination state: a stack of cursors so "Previous" works without offsets. */
export function useCursor() {
  const [stack, setStack] = useState<string[]>([]);
  const cursor = stack[stack.length - 1];
  return {
    cursor,
    page: stack.length + 1,
    next: (lastId: string) => setStack((s) => [...s, lastId]),
    prev: () => setStack((s) => s.slice(0, -1)),
    reset: () => setStack([]),
  };
}
