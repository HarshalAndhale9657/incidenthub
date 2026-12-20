import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads data with `load()` whenever deps change, optionally re-polling every `interval` ms
 * while the tab is visible. Ignores out-of-order responses, never overlaps polls, and refreshes
 * as soon as the tab becomes visible again.
 */
export function useApi(load, deps = [], { interval } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const loadRef = useRef(load);
  loadRef.current = load;
  const requestId = useRef(0);
  const inFlight = useRef(false);

  const reload = useCallback(async ({ silent = false } = {}) => {
    const id = ++requestId.current;
    if (!silent) setState((s) => ({ ...s, loading: true }));
    inFlight.current = true;
    try {
      const data = await loadRef.current();
      if (id === requestId.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (id === requestId.current) setState((s) => ({ data: s.data, error, loading: false }));
    } finally {
      if (id === requestId.current) inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    reload();
    if (!interval) return undefined;
    // Skip a tick while the previous request is still running, so a slow server can't make every
    // response arrive already superseded (found in a Code0 review).
    const poll = () => { if (!document.hidden && !inFlight.current) reload({ silent: true }); };
    const timer = setInterval(poll, interval);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  // Local updates (e.g. after Acknowledge) invalidate any poll already in flight, so an older
  // response can't overwrite fresher data (found in a Code0 review).
  const setData = useCallback((data) => {
    requestId.current += 1;
    inFlight.current = false;
    setState((s) => ({ ...s, data, error: null }));
  }, []);
  return { ...state, reload, setData };
}
