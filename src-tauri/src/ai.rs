use reqwest::Url;
use reqwest::header::{
    ACCEPT, AUTHORIZATION, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_TYPE, RETRY_AFTER,
    TRANSFER_ENCODING, USER_AGENT,
};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const KEY_SERVICE: &str = "com.mckee.creation.ai";
const KEY_ACCOUNT: &str = "api-key";
const MAX_CHAPTER_CHARS: usize = 200_000;
const MAX_ISSUES: usize = 200;
const MAX_MARKED_RATIO: usize = 30;
const MAX_RETRY_ATTEMPTS: u32 = 3;

#[derive(Debug, Clone)]
pub struct AiError {
    pub code: String,
    pub message: String,
    /// 仅供重试退避使用；不参与序列化。
    pub retry_after: Option<Duration>,
}

impl AiError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retry_after: None,
        }
    }

    fn with_retry_after(
        code: &str,
        message: impl Into<String>,
        seconds: Option<u64>,
    ) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retry_after: seconds.map(Duration::from_secs),
        }
    }
}

impl std::fmt::Display for AiError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.message)
    }
}

impl std::error::Error for AiError {}

impl Serialize for AiError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        (self.code.as_str(), self.message.as_str()).serialize(serializer)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    pub has_key: bool,
    pub stub: bool,
    pub keyring_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReviewRequest {
    pub job_id: String,
    pub title: String,
    pub text: String,
    pub base_url: String,
    pub model: String,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_chunk_chars")]
    pub chunk_chars: usize,
    #[serde(default = "default_json_mode")]
    pub json_mode: bool,
}

fn default_max_tokens() -> u32 {
    4096
}

fn default_temperature() -> f32 {
    0.0
}

fn default_timeout_ms() -> u64 {
    120_000
}

fn default_chunk_chars() -> usize {
    3000
}

fn default_json_mode() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReviewProgress {
    pub job_id: String,
    pub done: usize,
    pub total: usize,
}

pub const AI_PROGRESS_EVENT: &str = "ai-review-progress";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiIssue {
    pub original: String,
    pub replacement: String,
    pub category: String,
    pub reason: String,
    pub start_utf16: usize,
    pub end_utf16: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReviewResponse {
    pub job_id: String,
    pub issues: Vec<AiIssue>,
    pub dropped: usize,
    pub chunks: usize,
}

#[derive(Default, Clone)]
pub struct AiJobState {
    pub cancelled: Arc<Mutex<HashSet<String>>>,
}

pub fn stub_mode() -> bool {
    std::env::var("MCKEE_AI_STUB")
        .map(|value| value == "1")
        .unwrap_or(false)
}

pub fn status() -> AiStatus {
    let stub = stub_mode();
    if stub {
        return AiStatus {
            has_key: false,
            stub,
            keyring_error: None,
        };
    }
    match read_api_key() {
        Ok(has_key) => AiStatus {
            has_key,
            stub,
            keyring_error: None,
        },
        Err(error) => AiStatus {
            has_key: false,
            stub,
            keyring_error: Some(error.message),
        },
    }
}

#[cfg(target_os = "windows")]
fn key_entry() -> Result<keyring::Entry, AiError> {
    keyring::Entry::new(KEY_SERVICE, KEY_ACCOUNT)
        .map_err(|error| AiError::new("ai-keyring", format!("无法访问系统凭据：{error}")))
}

#[cfg(target_os = "windows")]
pub fn read_api_key() -> Result<bool, AiError> {
    let entry = key_entry()?;
    match entry.get_password() {
        Ok(password) => Ok(!password.is_empty()),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(error) => Err(AiError::new(
            "ai-keyring",
            format!("读取系统凭据失败：{error}"),
        )),
    }
}

#[cfg(target_os = "windows")]
fn read_secret() -> Result<Option<String>, AiError> {
    let entry = key_entry()?;
    match entry.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(AiError::new(
            "ai-keyring",
            format!("读取系统凭据失败：{error}"),
        )),
    }
}

#[cfg(target_os = "windows")]
pub fn set_api_key(key: &str) -> Result<(), AiError> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err(AiError::new("ai-key-missing", "API Key 不能为空"));
    }
    if trimmed.chars().count() > 4096 {
        return Err(AiError::new("ai-key-invalid", "API Key 过长"));
    }
    let entry = key_entry()?;
    entry
        .set_password(trimmed)
        .map_err(|error| AiError::new("ai-keyring", format!("保存系统凭据失败：{error}")))
}

#[cfg(target_os = "windows")]
pub fn delete_api_key() -> Result<(), AiError> {
    let entry = key_entry()?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(AiError::new(
            "ai-keyring",
            format!("删除系统凭据失败：{error}"),
        )),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn read_api_key() -> Result<bool, AiError> {
    Err(AiError::new("ai-keyring", "当前平台不支持系统凭据存储"))
}

#[cfg(not(target_os = "windows"))]
fn read_secret() -> Result<Option<String>, AiError> {
    Err(AiError::new("ai-keyring", "当前平台不支持系统凭据存储"))
}

#[cfg(not(target_os = "windows"))]
pub fn set_api_key(_key: &str) -> Result<(), AiError> {
    Err(AiError::new("ai-keyring", "当前平台不支持系统凭据存储"))
}

#[cfg(not(target_os = "windows"))]
pub fn delete_api_key() -> Result<(), AiError> {
    Err(AiError::new("ai-keyring", "当前平台不支持系统凭据存储"))
}

fn normalize_chat_url(base_url: &str) -> Result<Url, AiError> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Err(AiError::new("ai-not-configured", "尚未配置 API 地址"));
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let mut url = Url::parse(&with_scheme)
        .map_err(|error| AiError::new("ai-invalid-url", format!("API 地址无效：{error}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AiError::new("ai-invalid-url", "API 地址只支持 http/https"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(AiError::new(
            "ai-invalid-url",
            "API 地址不能包含查询参数或片段",
        ));
    }
    let path = url.path().trim_end_matches('/').to_string();
    let next_path = if path.ends_with("/chat/completions") {
        path
    } else if path.is_empty() || path == "/" {
        "/v1/chat/completions".to_string()
    } else {
        format!("{path}/chat/completions")
    };
    url.set_path(&next_path);
    Ok(url)
}

fn is_local_host(url: &Url) -> bool {
    matches!(
        url.host_str(),
        Some("127.0.0.1" | "localhost" | "::1" | "[::1]")
    )
}

fn is_cancelled(cancelled: &Arc<Mutex<HashSet<String>>>, job_id: &str) -> bool {
    cancelled
        .lock()
        .map(|guard| guard.contains(job_id))
        .unwrap_or(false)
}

fn clear_cancel(cancelled: &Arc<Mutex<HashSet<String>>>, job_id: &str) {
    if let Ok(mut guard) = cancelled.lock() {
        guard.remove(job_id);
    }
}

struct Chunk {
    text: String,
    base_utf16: usize,
}

fn split_for_review(text: &str, chunk_chars: usize, overlap: usize) -> Vec<Chunk> {
    let chars: Vec<char> = text.chars().collect();
    let total = chars.len();
    if total == 0 {
        return vec![Chunk {
            text: String::new(),
            base_utf16: 0,
        }];
    }
    let chunk_chars = chunk_chars.clamp(1000, 20_000);
    let overlap = overlap.min(chunk_chars / 4);
    let mut boundaries = Vec::with_capacity(total + 1);
    boundaries.push(0usize);
    let mut utf16 = 0usize;
    for ch in &chars {
        utf16 += ch.len_utf16();
        boundaries.push(utf16);
    }
    if total <= chunk_chars {
        return vec![Chunk {
            text: text.to_string(),
            base_utf16: 0,
        }];
    }
    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < total {
        let proposed = (start + chunk_chars).min(total);
        let end = if proposed < total {
            choose_boundary(&chars, start, proposed)
        } else {
            total
        };
        if end <= start {
            break;
        }
        let chunk_text: String = chars[start..end].iter().collect();
        chunks.push(Chunk {
            text: chunk_text,
            base_utf16: boundaries[start],
        });
        if end >= total {
            break;
        }
        let next = end.saturating_sub(overlap);
        start = if next <= start { end } else { next };
    }
    chunks
}

fn choose_boundary(chars: &[char], start: usize, proposed_end: usize) -> usize {
    let floor = start + ((proposed_end - start) * 8 / 10);
    for index in (floor..proposed_end.saturating_sub(1)).rev() {
        if chars[index] == '\n' && chars[index + 1] == '\n' {
            return index + 2;
        }
    }
    for index in (floor..proposed_end).rev() {
        if matches!(chars[index], '。' | '！' | '？' | '…' | '\n') {
            return index + 1;
        }
    }
    proposed_end
}

#[derive(Debug, Clone, Deserialize)]
struct RawIssue {
    #[serde(alias = "source")]
    original: String,
    #[serde(alias = "corrected")]
    replacement: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    occurrence: Option<u32>,
}

fn raw_issue_is_sane(raw: &RawIssue) -> bool {
    let original_chars = raw.original.chars().count();
    let replacement_chars = raw.replacement.chars().count();
    !raw.original.is_empty()
        && !raw.replacement.is_empty()
        && raw.original != raw.replacement
        && original_chars <= 120
        && replacement_chars <= 160
        && replacement_chars <= original_chars * 3 + 20
        && raw.replacement.matches('\n').count() <= raw.original.matches('\n').count()
}

fn locate_issues(chunk: &Chunk, raw_issues: Vec<RawIssue>) -> (Vec<AiIssue>, usize) {
    let mut located = Vec::new();
    let mut dropped = 0usize;
    for raw in raw_issues {
        if !raw_issue_is_sane(&raw) {
            dropped += 1;
            continue;
        }
        let matches: Vec<usize> = chunk
            .text
            .match_indices(&raw.original)
            .map(|(index, _)| index)
            .collect();
        let byte_index = match raw.occurrence {
            Some(occurrence) if occurrence > 0 => {
                matches.get(occurrence as usize - 1).copied()
            }
            _ if matches.len() == 1 => matches.first().copied(),
            _ => None,
        };
        let Some(byte_index) = byte_index else {
            dropped += 1;
            continue;
        };
        let local_utf16 = chunk.text[..byte_index].encode_utf16().count();
        let start_utf16 = chunk.base_utf16 + local_utf16;
        let end_utf16 = start_utf16 + raw.original.encode_utf16().count();
        located.push(AiIssue {
            original: raw.original,
            replacement: raw.replacement,
            category: if raw.category.trim().is_empty() {
                "其他".into()
            } else {
                raw.category.trim().to_string()
            },
            reason: raw.reason.trim().to_string(),
            start_utf16,
            end_utf16,
        });
    }
    (located, dropped)
}

fn parse_issues(content: &str) -> Result<Vec<RawIssue>, AiError> {
    let mut text = content.trim().trim_start_matches('\u{feff}').trim().to_string();
    if text.starts_with("```") {
        if let Some(first_newline) = text.find('\n') {
            text = text[first_newline + 1..].to_string();
        }
        if let Some(end) = text.rfind("```") {
            text.truncate(end);
        }
        text = text.trim().to_string();
    }
    let candidate = if text.starts_with('{') || text.starts_with('[') {
        text
    } else if let (Some(start), Some(end)) = (text.find('{'), text.rfind('}')) {
        text[start..=end].to_string()
    } else if let (Some(start), Some(end)) = (text.find('['), text.rfind(']')) {
        text[start..=end].to_string()
    } else {
        return Err(AiError::new("ai-bad-response", "AI 返回内容不是 JSON"));
    };
    let value: Value = serde_json::from_str(&candidate)
        .map_err(|error| AiError::new("ai-bad-response", format!("AI 返回 JSON 无效：{error}")))?;
    let array = if value.is_array() {
        value.as_array().cloned().unwrap_or_default()
    } else {
        value
            .get("issues")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| AiError::new("ai-bad-response", "AI 返回 JSON 缺少 issues 数组"))?
    };
    Ok(array
        .into_iter()
        .filter_map(|item| serde_json::from_value::<RawIssue>(item).ok())
        .collect())
}

const SYSTEM_PROMPT: &str = "你是中文小说校对助手。只找低级错误：错别字、多字/漏字、明显语病、\
标点误用、断句不当、重复用词、称谓/量词/数字前后矛盾、同一章内明显事实矛盾。\
断句检查只看标点层面的停顿是否妥当：长句缺少必要停顿、逗号/句号位置明显不当、\
引号内外标点归属错误、连续标点或缺失句末标点。断句修正只能增删或替换标点，\
不得借机改写句子内容、调整语序或增加段落换行。\
禁止改写文风、润色、调整叙事顺序、增删情节；禁止修改 Markdown 标题/列表/引用/粗体等结构；\
禁止返回整句或整段重写。每条修改必须是最小必要片段，original 必须逐字取自给定文本。\
尽量穷尽列举本章所有低级错误，不要遗漏。\
只输出严格 JSON，不要解释，不要 Markdown 代码块。";

fn user_prompt(title: &str, text: &str, index: usize, total: usize) -> String {
    format!(
        "章节标题（仅供参考，不要校对标题）：{title}\n\
         这是全章第 {index}/{total} 段；段首段尾可能被截断，不要评论截断处或跨段衔接。\n\n\
         要求：\n\
         1. original 必须与文本中的原文完全一致，含标点；尽量带 2–4 字上下文使 original 唯一，单条不超过 60 字。\n\
         2. 若 original 在文本中出现多次，附加 occurrence（从 1 开始的第几次出现）。\n\
         3. replacement 只替换 original 这一段后的结果。\n\
         4. category 只能取：错别字|多字漏字|语病|标点|断句|重复|称谓|数字|事实|其他。\n\
         5. 断句问题只允许增删或替换标点，必须保留原句文字与段落结构。\n\
         6. reason 不超过 30 字。\n\
         7. 没有错误返回 {{\"issues\":[]}}。\n\
         8. 不要省略任何一处；宁可多列，只要每条 original 都能在文本中唯一定位。\n\
         只输出：{{\"issues\":[{{\"original\":\"...\",\"replacement\":\"...\",\"category\":\"...\",\"reason\":\"...\",\"occurrence\":1}}]}}\n\n\
         文本开始 <<<\n{text}\n>>> 文本结束"
    )
}

#[derive(Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: String,
}

#[derive(Serialize)]
struct ResponseFormat {
    #[serde(rename = "type")]
    kind: &'static str,
}

#[derive(Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    messages: Vec<ChatMessage<'a>>,
    temperature: f32,
    max_tokens: u32,
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<ResponseFormat>,
}

#[derive(Deserialize)]
struct ChatResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Deserialize)]
struct ChatChoice {
    message: ChatMessageResponse,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct ChatMessageResponse {
    content: Option<String>,
}

fn request_body<'a>(
    model: &'a str,
    title: &str,
    text: &str,
    index: usize,
    total: usize,
    temperature: f32,
    max_tokens: u32,
    json_mode: bool,
) -> ChatRequest<'a> {
    ChatRequest {
        model,
        messages: vec![
            ChatMessage {
                role: "system",
                content: SYSTEM_PROMPT.to_string(),
            },
            ChatMessage {
                role: "user",
                content: user_prompt(title, text, index, total),
            },
        ],
        temperature,
        max_tokens,
        stream: false,
        response_format: json_mode.then_some(ResponseFormat { kind: "json_object" }),
    }
}

fn truncate_chars(text: &str, limit: usize) -> String {
    let chars: Vec<char> = text.chars().take(limit).collect();
    chars.into_iter().collect()
}

async fn request_chunk_once(
    client: &reqwest::Client,
    url: &Url,
    key: Option<&str>,
    request: &AiReviewRequest,
    chunk: &Chunk,
    index: usize,
    total: usize,
    timeout: Duration,
) -> Result<Vec<RawIssue>, AiError> {
    let started = Instant::now();
    let body = request_body(
        &request.model,
        &request.title,
        &chunk.text,
        index,
        total,
        request.temperature,
        request.max_tokens,
        request.json_mode,
    );
    let mut builder = client
        .post(url.clone())
        .header(CONTENT_TYPE, "application/json")
        .header(ACCEPT, "application/json")
        .header(USER_AGENT, concat!("McKeeCreation/", env!("CARGO_PKG_VERSION")))
        .timeout(timeout)
        .json(&body);
    if let Some(key) = key {
        builder = builder.header(AUTHORIZATION, format!("Bearer {key}"));
    }
    let response = builder.send().await.map_err(|error| {
        if error.is_timeout() {
            AiError::new("ai-timeout", "AI 请求超时，请稍后重试")
        } else if error.is_connect() {
            AiError::new("ai-network", format!("无法连接 AI 服务：{error}"))
        } else {
            AiError::new("ai-network", format!("AI 请求失败：{error}"))
        }
    })?;
    let status = response.status();
    let retry_after = response
        .headers()
        .get(RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("<none>")
        .to_string();
    let content_length = response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("<none>")
        .to_string();
    let content_encoding = response
        .headers()
        .get(CONTENT_ENCODING)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("<none>")
        .to_string();
    let transfer_encoding = response
        .headers()
        .get(TRANSFER_ENCODING)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("<none>")
        .to_string();
    let request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let response_meta = format!(
        "HTTP {}，content-type：{}，content-length：{}，content-encoding：{}，transfer-encoding：{}{}",
        status.as_u16(),
        content_type,
        content_length,
        content_encoding,
        transfer_encoding,
        request_id
            .as_deref()
            .map(|id| format!("，request-id：{id}"))
            .unwrap_or_default()
    );
    let body_text = match response.text().await {
        Ok(text) => text,
        Err(error) => {
            let elapsed = started.elapsed();
            if error.is_timeout() {
                return Err(AiError::new(
                    "ai-timeout",
                    format!(
                        "AI 响应超时（已等待 {} 秒，{response_meta}）；可在 AI 设置中提高超时时间",
                        elapsed.as_secs()
                    ),
                ));
            }
            let source = std::error::Error::source(&error)
                .map(|cause| cause.to_string())
                .unwrap_or_else(|| "<none>".into());
            return Err(AiError::new(
                "ai-network",
                format!(
                    "读取 AI 响应失败（{response_meta}；已等待 {} 毫秒）：{error}；底层：{source}",
                    elapsed.as_millis()
                ),
            ));
        }
    };
    if status.is_success() && body_text.trim().is_empty() {
        let hint = if request.json_mode {
            "；若持续失败，请在 AI 设置中关闭 JSON 模式"
        } else {
            ""
        };
        log::warn!("AI empty response: {response_meta}");
        return Err(AiError::new(
            "ai-empty-response",
            format!("AI 服务返回空响应（{response_meta}）{hint}"),
        ));
    }
    if !status.is_success() {
        let code = match status.as_u16() {
            400 | 422 => "ai-bad-request",
            401 | 403 => "ai-unauthorized",
            404 => "ai-not-found",
            408 => "ai-timeout",
            429 => "ai-rate-limited",
            500..=599 => "ai-server",
            _ => "ai-network",
        };
        let detail = if body_text.trim().is_empty() {
            format!("<空响应；{response_meta}>")
        } else {
            truncate_chars(&body_text, 500)
        };
        let mut message = format!("AI 服务返回 HTTP {}：{}", status.as_u16(), detail);
        let retry_after_secs = retry_after
            .as_deref()
            .and_then(parse_retry_after_secs);
        if let Some(seconds) = retry_after {
            message.push_str(&format!("（建议 {seconds} 秒后重试）"));
        }
        return Err(AiError::with_retry_after(
            code,
            message,
            retry_after_secs,
        ));
    }
    let parsed: ChatResponse = serde_json::from_str(&body_text).map_err(|error| {
        AiError::new(
            "ai-bad-response",
            format!(
                "AI 响应不是 OpenAI 兼容 JSON：{error}（{response_meta}）；{}",
                truncate_chars(&body_text, 200)
            ),
        )
    })?;
    let choice = parsed
        .choices
        .into_iter()
        .next()
        .ok_or_else(|| AiError::new("ai-bad-response", "AI 响应没有 choices"))?;
    if choice.finish_reason.as_deref() == Some("length") {
        return Err(AiError::new(
            "ai-truncated",
            "AI 返回被截断，请减小分段长度或提高 max tokens",
        ));
    }
    let content = choice
        .message
        .content
        .ok_or_else(|| AiError::new("ai-bad-response", "AI 响应没有正文内容"))?;
    let issues = parse_issues(&content)?;
    log::info!(
        "AI chunk {}/{} done in {} ms, {} issues",
        index,
        total,
        started.elapsed().as_millis(),
        issues.len()
    );
    Ok(issues)
}

fn parse_retry_after_secs(value: &str) -> Option<u64> {
    value.trim().parse::<u64>().ok()
}

fn is_retryable(code: &str) -> bool {
    matches!(
        code,
        "ai-timeout"
            | "ai-rate-limited"
            | "ai-server"
            | "ai-network"
            | "ai-empty-response"
    )
}

fn backoff_delay(error: &AiError, attempt: u32) -> Duration {
    if let Some(seconds) = error.retry_after {
        return Duration::from_secs(seconds.as_secs().clamp(1, 10));
    }
    Duration::from_millis(500u64 << (attempt.saturating_sub(1)).min(3))
}

async fn request_chunk_with_retry(
    client: &reqwest::Client,
    url: &Url,
    key: Option<&str>,
    request: &AiReviewRequest,
    chunk: &Chunk,
    index: usize,
    total: usize,
) -> Result<Vec<RawIssue>, AiError> {
    for attempt in 1..=MAX_RETRY_ATTEMPTS {
        let timeout = Duration::from_millis(
            request
                .timeout_ms
                .max(5_000)
                .saturating_mul(attempt as u64)
                .min(300_000),
        );
        match request_chunk_once(
            client, url, key, request, chunk, index, total, timeout,
        )
        .await
        {
            Ok(issues) => return Ok(issues),
            Err(error) => {
                let max_attempts = if error.code == "ai-timeout" {
                    2
                } else {
                    MAX_RETRY_ATTEMPTS
                };
                log::warn!(
                    "AI chunk {}/{} attempt {}/{} failed after {} ms: {}",
                    index,
                    total,
                    attempt,
                    max_attempts,
                    timeout.as_millis(),
                    error.code
                );
                if !is_retryable(&error.code) || attempt >= max_attempts {
                    return Err(error);
                }
                tokio::time::sleep(backoff_delay(&error, attempt)).await;
            }
        }
    }
    Err(AiError::new("ai-network", "AI 请求失败"))
}

const STUB_PAIRS: &[(&str, &str)] = &[
    ("快速的跑", "快速地跑"),
    ("既使", "即使"),
    ("做为", "作为"),
    ("”。", "。”"),
];

fn stub_issues(text: &str) -> Result<Vec<RawIssue>, AiError> {
    if text.contains("__AI_STUB_BAD_JSON__") {
        return Err(AiError::new("ai-bad-response", "AI 返回 JSON 无效：测试桩"));
    }
    if text.contains("__AI_STUB_REWRITE__") {
        return Ok(vec![RawIssue {
            original: "__AI_STUB_REWRITE__".into(),
            replacement: "__AI_STUB_REWRITE__".into(),
            category: "其他".into(),
            reason: "测试桩".into(),
            occurrence: Some(1),
        }]);
    }
    Ok(STUB_PAIRS
        .iter()
        .filter(|(original, _)| text.contains(*original))
        .map(|&(original, replacement)| RawIssue {
            original: original.to_string(),
            replacement: replacement.to_string(),
            category: if original.contains('。') || original.contains('，') {
                "标点".into()
            } else {
                "错别字".into()
            },
            reason: "测试桩修正".into(),
            occurrence: Some(1),
        })
        .collect())
}

pub async fn review_chapter(
    request: AiReviewRequest,
    cancelled: Arc<Mutex<HashSet<String>>>,
    on_progress: impl Fn(usize, usize) + Send + Sync + 'static,
) -> Result<AiReviewResponse, AiError> {
    let stub = stub_mode();
    let text = request.text.clone();
    let chapter_chars = text.chars().count();
    if chapter_chars == 0 {
        return Err(AiError::new("ai-not-configured", "章节正文为空"));
    }
    if chapter_chars > MAX_CHAPTER_CHARS {
        return Err(AiError::new("ai-too-long", "本章超过 20 万字，暂不支持校对"));
    }
    let chunk_chars = request.chunk_chars.clamp(1000, 20_000);
    let chunks = split_for_review(&text, chunk_chars, 200);
    let total_chunks = chunks.len();

    let (url, key, client) = if stub {
        (None, None, None)
    } else {
        if request.base_url.trim().is_empty() || request.model.trim().is_empty() {
            return Err(AiError::new(
                "ai-not-configured",
                "请先在 AI 设置中填写接口地址与模型",
            ));
        }
        let url = normalize_chat_url(&request.base_url)?;
        let local = is_local_host(&url);
        let key = match read_secret() {
            Ok(key) => key,
            Err(error) if local => {
                log::warn!("AI 系统凭据不可用，本机地址按无 Key 继续：{}", error.message);
                None
            }
            Err(error) => return Err(error),
        };
        if !local && key.is_none() {
            return Err(AiError::new(
                "ai-key-missing",
                "尚未保存 API Key，请先在 AI 设置中配置",
            ));
        }
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(300))
            .pool_max_idle_per_host(0)
            .build()
            .map_err(|error| AiError::new("ai-network", format!("创建 HTTP 客户端失败：{error}")))?;
        (Some(url), key, Some(client))
    };

    log::info!(
        "AI review start model={} url={} chunks={}",
        request.model,
        url.as_ref().map(Url::as_str).unwrap_or("(stub)"),
        total_chunks
    );

    let mut all_issues: Vec<AiIssue> = Vec::new();
    let mut dropped = 0usize;
    let mut done = 0usize;
    for (pair_index, pair) in chunks.chunks(2).enumerate() {
        let first_index = pair_index * 2 + 1;
        let first = async {
            if is_cancelled(&cancelled, &request.job_id) {
                return Err(AiError::new("ai-cancelled", "已取消本次 AI 校对"));
            }
            let raw = if stub {
                stub_issues(&pair[0].text)?
            } else {
                request_chunk_with_retry(
                    client.as_ref().expect("client should exist"),
                    url.as_ref().expect("url should exist"),
                    key.as_deref(),
                    &request,
                    &pair[0],
                    first_index,
                    total_chunks,
                )
                .await?
            };
            Ok(locate_issues(&pair[0], raw))
        };
        let second = pair.get(1).map(|chunk| async {
            if is_cancelled(&cancelled, &request.job_id) {
                return Err(AiError::new("ai-cancelled", "已取消本次 AI 校对"));
            }
            let raw = if stub {
                stub_issues(&chunk.text)?
            } else {
                request_chunk_with_retry(
                    client.as_ref().expect("client should exist"),
                    url.as_ref().expect("url should exist"),
                    key.as_deref(),
                    &request,
                    chunk,
                    first_index + 1,
                    total_chunks,
                )
                .await?
            };
            Ok(locate_issues(chunk, raw))
        });
        let (first_result, second_result) = match second {
            Some(second) => {
                let (first_result, second_result) =
                    futures::future::join(first, second).await;
                (first_result, Some(second_result))
            }
            None => (first.await, None),
        };
        for result in std::iter::once(first_result).chain(second_result) {
            let (located, dropped_here) = match result {
                Ok(result) => result,
                Err(error) => {
                    if error.code == "ai-cancelled" {
                        clear_cancel(&cancelled, &request.job_id);
                    }
                    return Err(error);
                }
            };
            all_issues.extend(located);
            dropped += dropped_here;
            done += 1;
        }
        on_progress(done, total_chunks);
    }
    clear_cancel(&cancelled, &request.job_id);

    let mut seen = HashSet::new();
    all_issues.retain(|issue| {
        seen.insert((
            issue.start_utf16,
            issue.end_utf16,
            issue.replacement.clone(),
        ))
    });
    all_issues.sort_by_key(|issue| (issue.start_utf16, issue.end_utf16));
    if all_issues.len() > MAX_ISSUES {
        return Err(AiError::new(
            "ai-sanity-failed",
            format!("AI 返回 {} 处修改，疑似整段重写，已拒绝", all_issues.len()),
        ));
    }
    let marked_chars: usize = all_issues
        .iter()
        .map(|issue| issue.original.chars().count())
        .sum();
    if marked_chars * 100 > chapter_chars * MAX_MARKED_RATIO {
        return Err(AiError::new(
            "ai-sanity-failed",
            "AI 修改覆盖超过全章 30%，疑似整段重写，已拒绝",
        ));
    }

    Ok(AiReviewResponse {
        job_id: request.job_id,
        issues: all_issues,
        dropped,
        chunks: total_chunks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_openai_compatible_urls() {
        assert_eq!(
            normalize_chat_url("https://api.openai.com")
                .unwrap()
                .as_str(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_url("https://api.deepseek.com/v1/")
                .unwrap()
                .as_str(),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_url("http://127.0.0.1:11434")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_url("https://host/api/v1/chat/completions/")
                .unwrap()
                .as_str(),
            "https://host/api/v1/chat/completions"
        );
        assert!(normalize_chat_url("ftp://host").is_err());
    }

    #[test]
    fn splits_at_paragraph_boundaries_and_covers_text() {
        let text = "甲。".repeat(1200);
        let chunks = split_for_review(&text, 1000, 200);
        assert!(chunks.len() > 1);
        assert_eq!(chunks[0].base_utf16, 0);
        assert!(chunks[0].text.chars().count() <= 1000);
        let last = chunks.last().unwrap();
        assert!(last.base_utf16 + last.text.encode_utf16().count() >= text.encode_utf16().count());
    }

    #[test]
    fn parses_fenced_issue_json() {
        let content = "```json\n{\"issues\":[{\"source\":\"既使\",\"corrected\":\"即使\",\"category\":\"错别字\",\"reason\":\"\"}]}\n```";
        let issues = parse_issues(content).unwrap();
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].original, "既使");
        assert_eq!(issues[0].replacement, "即使");
    }

    #[test]
    fn locates_utf16_offsets_and_handles_duplicates() {
        let chunk = Chunk {
            text: "甲说：既使这样。既使这样。".into(),
            base_utf16: 10,
        };
        let (issues, dropped) = locate_issues(
            &chunk,
            vec![
                RawIssue {
                    original: "既使".into(),
                    replacement: "即使".into(),
                    category: "错别字".into(),
                    reason: String::new(),
                    occurrence: Some(1),
                },
                RawIssue {
                    original: "既使".into(),
                    replacement: "即使".into(),
                    category: "错别字".into(),
                    reason: String::new(),
                    occurrence: None,
                },
            ],
        );
        assert_eq!(issues.len(), 1);
        assert_eq!(dropped, 1);
        assert_eq!(issues[0].start_utf16, 13);
    }

    #[test]
    fn prompt_covers_sentence_break_checks() {
        assert!(SYSTEM_PROMPT.contains("断句"));
        let prompt = user_prompt("测试章", "文本", 1, 1);
        assert!(prompt.contains("断句"));
        assert!(prompt.contains("只允许增删或替换标点"));
        assert!(prompt.contains("不要省略任何一处"));
    }

    #[test]
    fn json_mode_toggles_response_format() {
        let enabled = request_body("m", "t", "文本", 1, 1, 0.0, 4096, true);
        let value = serde_json::to_value(&enabled).unwrap();
        assert_eq!(value["response_format"]["type"], "json_object");

        let disabled = request_body("m", "t", "文本", 1, 1, 0.0, 4096, false);
        let value = serde_json::to_value(&disabled).unwrap();
        assert!(value.get("response_format").is_none());
    }

    #[test]
    fn json_mode_defaults_true_when_missing() {
        let request: AiReviewRequest = serde_json::from_value(serde_json::json!({
            "jobId": "job-1",
            "title": "章",
            "text": "正文",
            "baseUrl": "https://api.example.com/v1",
            "model": "model-x"
        }))
        .unwrap();
        assert!(request.json_mode);
    }

    #[test]
    fn parses_retry_after_seconds() {
        assert_eq!(parse_retry_after_secs("5"), Some(5));
        assert_eq!(parse_retry_after_secs(" 10 "), Some(10));
        assert_eq!(parse_retry_after_secs("soon"), None);
    }

    #[test]
    fn retry_classification_only_covers_transient_errors() {
        for code in [
            "ai-timeout",
            "ai-rate-limited",
            "ai-server",
            "ai-network",
            "ai-empty-response",
        ] {
            assert!(is_retryable(code), "{code} should retry");
        }
        for code in [
            "ai-unauthorized",
            "ai-not-found",
            "ai-bad-request",
            "ai-bad-response",
            "ai-truncated",
        ] {
            assert!(!is_retryable(code), "{code} should not retry");
        }
    }

    #[test]
    fn backoff_honors_retry_after_and_caps() {
        let rate_limited =
            AiError::with_retry_after("ai-rate-limited", "busy", Some(60));
        assert_eq!(backoff_delay(&rate_limited, 1), Duration::from_secs(10));
        let timeout = AiError::new("ai-timeout", "slow");
        assert_eq!(backoff_delay(&timeout, 1), Duration::from_millis(500));
        assert_eq!(backoff_delay(&timeout, 2), Duration::from_millis(1000));
        assert_eq!(backoff_delay(&timeout, 9), Duration::from_millis(4000));
    }

    #[test]
    fn sanity_rejects_rewrites() {
        let raw = RawIssue {
            original: "短".into(),
            replacement: "很".repeat(160),
            category: "其他".into(),
            reason: String::new(),
            occurrence: None,
        };
        assert!(!raw_issue_is_sane(&raw));
    }
}