import { useCallback, useEffect, useRef, useState } from 'react';

export const CHUNK = 300;

/** Invisible marker after the last rendered row; asks for more once it nears the scroll pane's bottom. */
function Sentinel({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = el.closest('.diff-scroll, .file-list');
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onVisible(), {
      root,
      rootMargin: '0px 0px 1500px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [onVisible]);
  return <div ref={ref} className="chunk-sentinel" aria-hidden="true" />;
}

/**
 * Renders a long list in chunks: the first `chunk` items, then another chunk each time the
 * reader scrolls near the end. `resetKey` starts over (a different file, filter or layout).
 */
export function useChunks(total: number, resetKey: string, chunk = CHUNK) {
  const [state, setState] = useState({ key: resetKey, limit: chunk });
  const limit = state.key === resetKey ? state.limit : chunk;
  const more = useCallback(
    () => setState((s) => ({ key: resetKey, limit: (s.key === resetKey ? s.limit : chunk) + chunk })),
    [resetKey, chunk],
  );
  /** Make sure item `index` is rendered (keyboard moves past the rendered end). */
  const ensure = useCallback(
    (index: number) =>
      setState((s) => {
        const cur = s.key === resetKey ? s.limit : chunk;
        return index < cur ? s : { key: resetKey, limit: (Math.floor(index / chunk) + 2) * chunk };
      }),
    [resetKey, chunk],
  );
  const shown = Math.min(total, limit);
  // keyed by the rendered count, so a fresh observer re-checks after every chunk lands
  const sentinel = shown < total ? <Sentinel key={shown} onVisible={more} /> : null;
  return { shown, sentinel, ensure };
}
