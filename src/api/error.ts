export class CommandError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'CommandError'
  }

  override toString() { return this.message }
}

export function commandError(reason: unknown): Error {
  if (reason instanceof Error) return reason
  if (reason !== null && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string') {
    return new CommandError('code' in reason && typeof reason.code === 'string' ? reason.code : 'UNKNOWN', reason.message)
  }
  return new CommandError('UNKNOWN', String(reason))
}
