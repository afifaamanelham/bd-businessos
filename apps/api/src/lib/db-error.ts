function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code: unknown }).code);
  }
  return '';
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return '';
}

export function isUniqueViolation(error: unknown): boolean {
  return codeOf(error) === 'P2002' || errorText(error).includes('23505');
}

export function isIdempotencyViolation(error: unknown): boolean {
  if (!isUniqueViolation(error)) return errorText(error).includes('sales_idempotency');
  const meta =
    typeof error === 'object' && error !== null && 'meta' in error
      ? JSON.stringify((error as { meta: unknown }).meta ?? {})
      : '';
  return meta.includes('idempotency') || errorText(error).includes('idempotency');
}

export function dbMessageIncludes(error: unknown, snippet: string): boolean {
  return errorText(error).includes(snippet);
}
