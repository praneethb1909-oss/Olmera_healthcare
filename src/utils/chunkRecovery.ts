const CHUNK_RELOAD_KEY = 'olmera_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : '';

  return (
    /Failed to fetch dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /ChunkLoadError/i.test(message) ||
    /Loading chunk [\d\w]+ failed/i.test(message)
  );
}

/**
 * Triggers a single page reload after a stale-chunk error (typically caused by
 * a new Vercel deployment replacing hashed files under /assets/ while a tab is open).
 * Guarded by a short cooldown in sessionStorage to prevent reload loops when offline.
 */
export function attemptChunkReload(): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
    const now = Date.now();
    if (last && now - last < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    // If sessionStorage is blocked, avoid automatic reload to prevent loops.
    return false;
  }

  window.location.reload();
  return true;
}
