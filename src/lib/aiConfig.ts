import { load } from '@tauri-apps/plugin-store'
import { isTauriRuntime } from '../data/gateway'

export interface AiConfig {
  baseUrl: string
  model: string
  maxTokens: number
  temperature: number
  timeoutMs: number
  chunkChars: number
  jsonMode: boolean
}

export interface AiPreset {
  id: string
  label: string
  baseUrl: string
  model: string
}

export const AI_PRESETS: AiPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'ollama',
    label: 'Ollama（本机）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    model: '',
  },
]

export const DEFAULT_AI_CONFIG: AiConfig = {
  baseUrl: '',
  model: '',
  maxTokens: 4096,
  temperature: 0,
  timeoutMs: 120_000,
  chunkChars: 3000,
  jsonMode: true,
}

const STORE_FILE = 'ai-settings.json'
const STORE_KEY = 'settings'

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function normalizeAiConfig(input: Partial<AiConfig> | null | undefined): AiConfig {
  return {
    baseUrl: String(input?.baseUrl ?? DEFAULT_AI_CONFIG.baseUrl).trim(),
    model: String(input?.model ?? DEFAULT_AI_CONFIG.model).trim(),
    maxTokens: Math.round(
      clamp(
        Number(input?.maxTokens),
        256,
        32_768,
        DEFAULT_AI_CONFIG.maxTokens,
      ),
    ),
    temperature: clamp(
      Number(input?.temperature),
      0,
      2,
      DEFAULT_AI_CONFIG.temperature,
    ),
    timeoutMs: Math.round(
      clamp(
        Number(input?.timeoutMs),
        5_000,
        300_000,
        DEFAULT_AI_CONFIG.timeoutMs,
      ),
    ),
    chunkChars: Math.round(
      clamp(
        Number(input?.chunkChars),
        1_000,
        20_000,
        DEFAULT_AI_CONFIG.chunkChars,
      ),
    ),
    jsonMode: input?.jsonMode !== false,
  }
}

export async function loadAiConfig(): Promise<AiConfig> {
  if (!isTauriRuntime()) return { ...DEFAULT_AI_CONFIG }
  try {
    const store = await load(STORE_FILE, { autoSave: false })
    const saved = await store.get<Partial<AiConfig>>(STORE_KEY)
    return normalizeAiConfig(saved)
  } catch {
    return { ...DEFAULT_AI_CONFIG }
  }
}

export async function saveAiConfig(config: AiConfig): Promise<AiConfig> {
  const normalized = normalizeAiConfig(config)
  if (!isTauriRuntime()) return normalized
  const store = await load(STORE_FILE, { autoSave: false })
  await store.set(STORE_KEY, normalized)
  await store.save()
  return normalized
}

export function isLocalAiBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim()
  if (!trimmed) return false
  try {
    const url = new URL(
      trimmed.includes('://') ? trimmed : `https://${trimmed}`,
    )
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

export function estimateChunks(textLength: number, chunkChars: number): number {
  const safeChunk = Math.max(1000, chunkChars)
  if (textLength <= safeChunk) return 1
  const overlap = Math.min(200, Math.floor(safeChunk / 4))
  return Math.max(1, Math.ceil((textLength - overlap) / (safeChunk - overlap)))
}