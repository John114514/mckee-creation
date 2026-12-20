export function countWords(text: string): number {
  return text.replace(/\s+/g, '').length
}

export function formatWords(n: number): string {
  if (n >= 10000) {
    return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)} 万字`
  }
  return `${n} 字`
}

export function pct(part: number, total: number): number {
  if (total <= 0) return 0
  return Math.min(100, Math.round((part / total) * 100))
}