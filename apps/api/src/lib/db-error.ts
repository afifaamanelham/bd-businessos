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

export function dbMessageIncludes(error: unknown, snippet: string): boolean {
  return errorText(error).includes(snippet);
}
