// The desktop backend rejects with plain strings, and the interface translates them by exact match.
export class AppError extends Error {}

export function fail(message: string): never {
  throw new AppError(message);
}

export function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  return error instanceof Error ? error.message : String(error);
}
