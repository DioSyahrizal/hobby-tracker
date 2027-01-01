import type { ZodType } from 'zod';
import { AppError } from './errors.js';

/**
 * Thin wrapper around the global `fetch` for upstream API calls.
 *
 * - 10s default timeout via AbortController
 * - Normalizes non-2xx responses into `AppError('UPSTREAM_ERROR', …, 502)` so
 *   the global error handler returns a clean 502 to clients
 * - Returns parsed JSON typed as `unknown` (callers validate with Zod)
 */
export interface FetchJsonOptions {
  timeoutMs?: number;
  /** Label used in error messages (e.g. "RAWG", "Jikan"). */
  upstream: string;
  headers?: Record<string, string>;
}

export async function fetchJson(url: string, opts: FetchJsonOptions): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, opts.timeoutMs ?? 10_000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', ...opts.headers },
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new AppError('UPSTREAM_ERROR', `${opts.upstream} returned ${String(res.status)}`, 502);
    }
    // The deadline covers the response body as well as the initial headers.
    return await res.json();
  } catch (error) {
    if (error instanceof AppError) throw error;
    // Fetch errors can include upstream URLs with API keys.
    const reason = controller.signal.aborted
      ? 'timed out'
      : error instanceof SyntaxError
        ? 'returned non-JSON response'
        : 'request failed';
    throw new AppError('UPSTREAM_ERROR', `${opts.upstream} ${reason}`, 502);
  } finally {
    clearTimeout(timeout);
  }
}

/** Keep malformed provider data out of the cache, client errors and logs. */
export function parseUpstream<T>(schema: ZodType<T>, data: unknown, upstream: string): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new AppError('UPSTREAM_ERROR', `${upstream} returned an invalid response`, 502);
  }
  return result.data;
}
