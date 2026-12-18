import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads data with `load()` whenever deps change, optionally re-polling every `interval` ms
 * while the tab is visible. Ignores out-of-order responses.
 */
export function useApi(load, deps = [], { interval } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const loadRef = useRef(load);
  loadRef.current = load;
  const requestId = useRef(0);

  const reload = useCallback(async ({ silent = false } = {}) => {
    const id = ++requestId.current;
    if (!silent) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await loadRef.current();
      if (id === requestId.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (id === requestId.current) setState((s) => ({ data: s.data, error, loading: false }));
    }
  }, []);

  useEffect(() => {
    reload();
    if (!interval) return undefined;
    const timer = setInterval(() => {
      if (!document.hidden) reload({ silent: true });
    }, interval);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const setData = useCallback((data) => setState((s) => ({ ...s, data, error: null })), []);
  return { ...state, reload, setData };
}
