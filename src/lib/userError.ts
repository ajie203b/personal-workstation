export function toUserError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  const { name, message } = error
  if (name === 'NotReadableError' || /requested file could not be read/i.test(message)) {
    return '无法读取文件。请先保存到本机，再重新选取。'
  }
  if (name === 'TimeoutError' || /timed?\s*out|timeout/i.test(message)) {
    return '请求超时。请检查网络后重试。'
  }
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return '无法连接。请检查网络后重试。'
  }
  return /[\u3400-\u9fff]/.test(message) ? message : fallback
}
