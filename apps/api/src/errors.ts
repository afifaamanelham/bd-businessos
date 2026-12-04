import type { NextFunction, Request, Response } from 'express';
import { DomainError, InvalidDateKeyError } from '@bd/shared';

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: unknown;

  constructor(status: number, code: string, message: string, fields?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    res.status(err.status).json({
      error: { code: err.code, message: err.message, fields: err.fields },
    });
    return;
  }
  if (err instanceof DomainError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof InvalidDateKeyError) {
    res.status(400).json({ error: { code: 'DATE', message: err.message } });
    return;
  }
  if (isParserError(err, 'entity.parse.failed', 400)) {
    res.status(400).json({
      error: { code: 'VALIDATION', message: 'The request body is not valid JSON.' },
    });
    return;
  }
  if (isParserError(err, 'entity.too.large', 413)) {
    res.status(413).json({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request is too large.' },
    });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } });
}

function isParserError(err: unknown, type: string, status: number): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const parsed = err as { type?: string; status?: number; statusCode?: number };
  return parsed.type === type || parsed.status === status || parsed.statusCode === status;
}
