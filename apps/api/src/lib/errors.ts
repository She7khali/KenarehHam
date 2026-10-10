export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly headers?: Record<string, string>,
  ) {
    super(message ?? code);
  }
}

export const badRequest = (code: string, msg?: string) => new HttpError(400, code, msg);
export const unauthorized = (code = 'unauthorized', msg?: string) => new HttpError(401, code, msg);
export const forbidden = (code = 'forbidden', msg?: string) => new HttpError(403, code, msg);
export const notFound = (code = 'not_found', msg?: string) => new HttpError(404, code, msg);
export const conflict = (code: string, msg?: string) => new HttpError(409, code, msg);
export const tooMany = (retryAfterSec: number) =>
  new HttpError(429, 'rate_limited', 'Too many attempts. Try again later.', {
    'Retry-After': String(Math.max(1, Math.ceil(retryAfterSec))),
  });

/** Postgres unique violation, from node-postgres, PGlite, or wrapped by drizzle. */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | undefined;
  return e?.code === '23505' || e?.cause?.code === '23505';
}
