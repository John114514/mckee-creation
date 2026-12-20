import { invoke } from '@tauri-apps/api/core'

export interface AiStatus {
  hasKey: boolean
  stub: boolean
  keyringError: string | null
}

export interface AiIssuePayload {
  original: string
  replacement: string
  category: string
  reason: string
  startUtf16: number
  endUtf16: number
}

export interface AiReviewRequest {
  jobId: string
  title: string
  text: string
  baseUrl: string
  model: string
  maxTokens: number
  temperature: number
  timeoutMs: number
  chunkChars: number
  jsonMode: boolean
}

export interface AiReviewProgress {
  jobId: string
  done: number
  total: number
}

export interface AiReviewResponse {
  jobId: string
  issues: AiIssuePayload[]
  dropped: number
  chunks: number
}

export interface AiFailure {
  code: string
  message: string
}

export function parseAiFailure(error: unknown): AiFailure {
  if (Array.isArray(error) && error.length >= 2) {
    return { code: String(error[0]), message: String(error[1]) }
  }
  if (error && typeof error === 'object') {
    const candidate = error as {
      code?: unknown
      message?: unknown
    }
    if (typeof candidate.code === 'string') {
      return {
        code: candidate.code,
        message:
          typeof candidate.message === 'string'
            ? candidate.message
            : candidate.code,
      }
    }
  }
  if (error instanceof Error) {
    return { code: 'ai-network', message: error.message }
  }
  return { code: 'ai-network', message: String(error) }
}

export async function aiGetStatus(): Promise<AiStatus> {
  return invoke<AiStatus>('ai_get_status')
}

export async function aiSetApiKey(key: string): Promise<void> {
  await invoke('ai_set_api_key', { key })
}

export async function aiDeleteApiKey(): Promise<void> {
  await invoke('ai_delete_api_key')
}

export async function aiReviewChapter(
  request: AiReviewRequest,
): Promise<AiReviewResponse> {
  return invoke<AiReviewResponse>('ai_review_chapter', { request })
}

export async function aiCancelReview(jobId: string): Promise<void> {
  await invoke('ai_cancel_review', { jobId })
}

const ERROR_LABELS: Record<string, string> = {
  'ai-not-configured': '尚未配置 AI 服务',
  'ai-key-missing': '尚未保存 API Key',
  'ai-keyring': '系统凭据读写失败',
  'ai-invalid-url': 'API 地址无效',
  'ai-network': '网络连接失败',
  'ai-timeout': '请求超时',
  'ai-bad-request': '请求参数有误',
  'ai-unauthorized': 'API Key 无效或没有权限',
  'ai-not-found': '接口地址可能不正确',
  'ai-rate-limited': '请求过于频繁',
  'ai-server': 'AI 服务暂时不可用',
  'ai-bad-response': 'AI 返回格式无法解析',
  'ai-empty-response': 'AI 服务返回空响应',
  'ai-truncated': 'AI 返回被截断',
  'ai-sanity-failed': 'AI 返回疑似整段重写',
  'ai-too-long': '章节过长',
  'ai-cancelled': '已取消',
}

export function aiErrorTitle(code: string): string {
  return ERROR_LABELS[code] ?? 'AI 校对失败'
}