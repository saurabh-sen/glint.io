"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface State<T> {
  key: string;
  data?: T;
  error?: Error;
}

/**
 * Minimal client data hook. Re-fetches whenever `key` changes; `key = null` skips fetching.
 * While a new key loads, the previous data stays visible (`loading` is true).
 */
export function useApi<T>(key: string | null, fetcher: () => Promise<T>) {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<State<T> | null>(null);
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  const fullKey = key === null ? null : `${key}#${nonce}`;

  useEffect(() => {
    if (fullKey === null) return;
    let cancelled = false;
    fetcherRef.current().then(
      (data) => {
        if (!cancelled) setState({ key: fullKey, data });
      },
      (err: unknown) => {
        if (!cancelled) setState({ key: fullKey, error: err instanceof Error ? err : new Error(String(err)) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [fullKey]);

  const current = state && state.key === fullKey ? state : null;
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const mutate = useCallback(
    (data: T) => setState((s) => ({ key: s?.key ?? "", data })),
    [],
  );

  return {
    data: state?.data,
    error: current?.error,
    loading: fullKey !== null && !current,
    reload,
    mutate,
  };
}
