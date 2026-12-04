/**
 * A problem the user can fix, such as "not enough stock".
 * The API turns this into an HTTP error. It is not a crash.
 */
export class DomainError extends Error {
  readonly status: number;

  constructor(
    readonly code: string,
    message: string,
    status = 400,
  ) {
    super(message);
    this.name = 'DomainError';
    this.status = status;
  }
}
