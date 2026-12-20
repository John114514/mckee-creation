export function formatProjectError(error: unknown): string {
  if (Array.isArray(error) && error.length >= 2) {
    return String(error[1] ?? error[0])
  }
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return '未知错误'
}

export function isConflictError(error: unknown): boolean {
  return Array.isArray(error) && error[0] === 'conflict'
}