import { useEffect, useState } from 'react';

export const pending = Object.freeze({ data: null, error: null, loading: true });

export function useScopedData(scope, load) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const update = response => {
      if (!controller.signal.aborted) setResult({ ...response, scope, loading: false });
    };
    load(controller.signal).then(update, () => update({ data: null, error: 'The data request failed.' }));
    return () => controller.abort();
  }, [scope]);
  return result?.scope === scope ? result : pending;
}
