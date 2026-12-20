import { useEffect, useState, type ReactNode } from 'react'
import {
  aiDeleteApiKey,
  aiGetStatus,
  aiSetApiKey,
  parseAiFailure,
  type AiStatus,
} from '../lib/aiGateway'
import {
  AI_PRESETS,
  DEFAULT_AI_CONFIG,
  loadAiConfig,
  saveAiConfig,
  type AiConfig,
} from '../lib/aiConfig'
import { closeAiSettings, useAiSettingsOpen } from '../lib/aiSettings'
import { confirmDialog } from '../lib/dialog'

function Field({
  label,
  children,
  hint,
}: {
  label: string
  children: ReactNode
  hint?: ReactNode
}) {
  return (
    <label className="ai-settings-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function AiSettingsDialog() {
  const open = useAiSettingsOpen()
  const [config, setConfig] = useState<AiConfig>(DEFAULT_AI_CONFIG)
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setNotice(null)
    setError(null)
    setApiKey('')
    void Promise.all([loadAiConfig(), aiGetStatus()])
      .then(([loaded, current]) => {
        setConfig(loaded)
        setStatus(current)
      })
      .catch((cause) => {
        setError(parseAiFailure(cause).message)
      })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('.dialog-panel')) return
      event.preventDefault()
      closeAiSettings()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  if (!open) return null

  const update = <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => {
    setConfig((previous) => ({ ...previous, [key]: value }))
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      if (apiKey.trim()) {
        await aiSetApiKey(apiKey.trim())
        setApiKey('')
      }
      await saveAiConfig(config)
      setStatus(await aiGetStatus())
      setNotice('AI 设置已保存')
    } catch (cause) {
      setError(parseAiFailure(cause).message)
    } finally {
      setBusy(false)
    }
  }

  const removeKey = async () => {
    const confirmed = await confirmDialog({
      title: '删除 API Key',
      message: '删除后需要重新填写 Key 才能校对非本机地址。',
      confirmText: '删除',
      cancelText: '取消',
      danger: true,
    })
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      await aiDeleteApiKey()
      setStatus(await aiGetStatus())
      setNotice('已删除系统凭据中的 API Key')
    } catch (cause) {
      setError(parseAiFailure(cause).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="ai-settings-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) closeAiSettings()
      }}
    >
      <section
        className="ai-settings-panel"
        role="dialog"
        aria-modal="true"
        aria-label="AI 服务设置"
        data-ai-settings
      >
        <header className="ai-settings-head">
          <div>
            <div className="ai-settings-title">AI 服务设置</div>
            <div className="ai-settings-sub">
              章节正文只会发送到此处配置的 OpenAI 兼容服务。
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            data-ai-settings-action="close"
            aria-label="关闭"
            onClick={closeAiSettings}
          >
            ×
          </button>
        </header>

        {status?.stub && (
          <div className="ai-settings-banner">
            当前为测试模式（MCKEE_AI_STUB），不会发起真实网络请求，也不会使用
            API Key。
          </div>
        )}
        {status?.keyringError && (
          <div className="ai-settings-error">{status.keyringError}</div>
        )}
        {error && <div className="ai-settings-error">{error}</div>}
        {notice && <div className="ai-settings-notice">{notice}</div>}

        <div className="ai-settings-presets">
          {AI_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`btn small ${
                config.baseUrl === preset.baseUrl &&
                config.model === preset.model
                  ? 'primary'
                  : 'ghost'
              }`}
              data-ai-preset={preset.id}
              onClick={() => {
                if (preset.id === 'custom') {
                  setConfig((previous) => ({
                    ...previous,
                    baseUrl: '',
                    model: '',
                  }))
                } else {
                  setConfig((previous) => ({
                    ...previous,
                    baseUrl: preset.baseUrl,
                    model: preset.model,
                  }))
                }
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="ai-settings-grid">
          <Field
            label="接口地址"
            hint="OpenAI 兼容 base URL；无路径时自动补 /v1/chat/completions。"
          >
            <input
              className="input"
              data-ai-settings-field="base-url"
              value={config.baseUrl}
              placeholder="https://api.openai.com/v1"
              onChange={(event) => update('baseUrl', event.target.value)}
              spellCheck={false}
            />
          </Field>
          <Field label="模型">
            <input
              className="input"
              data-ai-settings-field="model"
              value={config.model}
              placeholder="gpt-4o-mini / deepseek-chat"
              onChange={(event) => update('model', event.target.value)}
              spellCheck={false}
            />
          </Field>
          <Field
            label="API Key"
            hint={
              status?.hasKey
                ? '系统中已保存 Key；此处留空表示不修改。'
                : '保存到 Windows 系统凭据管理器，不写入项目或 JSON 配置。'
            }
          >
            <div className="ai-key-row">
              <input
                className="input"
                data-ai-settings-field="api-key"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={apiKey}
                placeholder={status?.hasKey ? '已保存（不显示）' : 'sk-...'}
                onChange={(event) => setApiKey(event.target.value)}
              />
              {status?.hasKey && (
                <button
                  type="button"
                  className="btn small ghost"
                  data-ai-settings-action="delete-key"
                  onClick={() => void removeKey()}
                  disabled={busy}
                >
                  删除密钥
                </button>
              )}
            </div>
          </Field>
          <Field label="max tokens" hint="单次请求返回上限；出错时可适当提高。">
            <input
              className="input"
              data-ai-settings-field="max-tokens"
              type="number"
              min={256}
              max={32768}
              value={config.maxTokens}
              onChange={(event) =>
                update('maxTokens', Number(event.target.value))
              }
            />
          </Field>
          <Field label="temperature" hint="校对建议 0，结果更稳定。">
            <input
              className="input"
              data-ai-settings-field="temperature"
              type="number"
              min={0}
              max={2}
              step={0.1}
              value={config.temperature}
              onChange={(event) =>
                update('temperature', Number(event.target.value))
              }
            />
          </Field>
          <Field
            label="JSON 模式"
            hint="声明 response_format=json_object；若服务商不识别该字段报错，请关闭。"
          >
            <span className="ai-settings-check">
              <input
                type="checkbox"
                data-ai-settings-field="json-mode"
                checked={config.jsonMode}
                onChange={(event) =>
                  update('jsonMode', event.target.checked)
                }
              />
              请求 JSON 结构化输出
            </span>
          </Field>
          <Field label="超时（毫秒）" hint="默认 120000；服务商较慢时可提高到 180000。">
            <input
              className="input"
              data-ai-settings-field="timeout"
              type="number"
              min={5000}
              max={300000}
              step={1000}
              value={config.timeoutMs}
              onChange={(event) =>
                update('timeoutMs', Number(event.target.value))
              }
            />
          </Field>
          <Field
            label="分段长度"
            hint="长章节按此字符数分段请求；默认 3000，越小单段越快。"
          >
            <input
              className="input"
              data-ai-settings-field="chunk-chars"
              type="number"
              min={1000}
              max={20000}
              step={500}
              value={config.chunkChars}
              onChange={(event) =>
                update('chunkChars', Number(event.target.value))
              }
            />
          </Field>
        </div>

        <div className="ai-settings-privacy">
          校对会把当前章节正文发送到上述服务。请勿在不可信的第三方服务上校对未公开作品。
        </div>

        <footer className="ai-settings-actions">
          <button
            type="button"
            className="btn small ghost"
            data-ai-settings-action="cancel"
            onClick={closeAiSettings}
            disabled={busy}
          >
            关闭
          </button>
          <button
            type="button"
            className="btn small primary"
            data-ai-settings-action="save"
            onClick={() => void save()}
            disabled={busy}
          >
            {busy ? '保存中…' : '保存设置'}
          </button>
        </footer>
      </section>
    </div>
  )
}

export function AiSettingsDialogHost() {
  return <AiSettingsDialog />
}
