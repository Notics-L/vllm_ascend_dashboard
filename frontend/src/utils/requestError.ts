function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function responseErrorText(error: unknown, field: 'detail' | 'msg' = 'detail') {
  if (!isRecord(error) || !isRecord(error.response) || !isRecord(error.response.data)) return undefined
  const value = error.response.data[field]
  return typeof value === 'string' ? value : undefined
}

export function errorText(error: unknown) {
  return isRecord(error) && typeof error.message === 'string' ? error.message : undefined
}
