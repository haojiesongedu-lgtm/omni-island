use chrono::{DateTime, Local, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQuota {
    pub label: String,
    pub used_percent: f64,
    pub remaining_percent: f64,
    pub reset_at_ms: Option<i64>,
    pub reset_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub status: String,
    pub today_sessions: Option<u32>,
    pub total_tokens: Option<u64>,
    pub primary_quota: Option<AgentQuota>,
    pub secondary_quota: Option<AgentQuota>,
    pub last_active_ms: Option<i64>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsUsageSnapshot {
    pub checked_at: i64,
    pub agents: Vec<AgentUsage>,
}

fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn find_binary(name: &str) -> bool {
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            if dir.join(&exe).is_file() {
                return true;
            }
        }
    }
    if let Some(home) = home_dir() {
        for extra in [
            home.join(".local/bin"),
            home.join(".cargo/bin"),
            home.join(".npm-global/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ] {
            if extra.join(&exe).is_file() {
                return true;
            }
        }
    }
    false
}

fn modified_ms(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
}

pub fn format_tokens(tokens: u64) -> String {
    if tokens >= 1_000_000 {
        format!("{:.1}M tokens", tokens as f64 / 1_000_000.0)
    } else if tokens >= 1_000 {
        format!("{:.1}K tokens", tokens as f64 / 1_000.0)
    } else {
        format!("{tokens} tokens")
    }
}

fn collect_recent_files(root: &Path, ext: &str, depth: usize, out: &mut Vec<(i64, PathBuf)>) {
    if depth == 0 || !root.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            collect_recent_files(&path, ext, depth - 1, out);
        } else if kind.is_file() && path.extension().and_then(|e| e.to_str()) == Some(ext) {
            if let Ok(meta) = entry.metadata() {
                if let Some(ms) = modified_ms(&meta) {
                    out.push((ms, path));
                }
            }
        }
    }
}

const FIVE_HOURS: i64 = 300;
const ONE_WEEK: i64 = 10_080;

#[derive(Deserialize)]
struct CodexLine {
    timestamp: Option<String>,
    #[serde(rename = "type")]
    kind: String,
    payload: CodexPayload,
}

#[derive(Deserialize)]
struct CodexPayload {
    id: Option<String>,
    session_id: Option<String>,
    creator_account_id: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    info: Option<TokenInfo>,
    rate_limits: Option<RateLimits>,
}

#[derive(Deserialize)]
struct TokenInfo {
    total_token_usage: Option<TokenUsage>,
}

#[derive(Deserialize)]
struct TokenUsage {
    total_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct RateLimits {
    limit_id: Option<String>,
    primary: Option<RateWindow>,
    secondary: Option<RateWindow>,
}

#[derive(Deserialize)]
struct RateWindow {
    used_percent: Option<f64>,
    window_minutes: Option<i64>,
    resets_at: Option<i64>,
}

#[derive(Default)]
struct CodexSession {
    started: Option<i64>,
    last_activity: Option<i64>,
    account: Option<String>,
    counts: Vec<(i64, u64)>,
    quotas: [Option<(i64, RateWindow)>; 2],
}

impl CodexSession {
    fn ingest(&mut self, line: CodexLine, at: Option<i64>) -> Option<String> {
        let payload = line.payload;
        if line.kind == "session_meta" {
            self.started = self.started.min(at).or(self.started).or(at);
            self.last_activity = self.last_activity.max(at);
            self.account = payload
                .creator_account_id
                .filter(|id| !id.is_empty())
                .or(self.account.take());
            return payload.id.or(payload.session_id);
        }
        if line.kind != "event_msg" || payload.kind.as_deref() != Some("token_count") {
            return None;
        }
        let Some(at) = at else { return None };
        self.last_activity = self.last_activity.max(Some(at));
        if let Some(tokens) = payload
            .info
            .and_then(|info| info.total_token_usage)
            .and_then(|usage| usage.total_tokens)
        {
            self.counts.push((at, tokens));
        }
        if let Some(limits) = payload.rate_limits {
            if limits.limit_id.as_deref().is_some_and(|id| id != "codex") {
                return None;
            }
            for window in [limits.primary, limits.secondary].into_iter().flatten() {
                let index = match window.window_minutes {
                    Some(FIVE_HOURS) => 0,
                    Some(ONE_WEEK) => 1,
                    _ => continue,
                };
                if window
                    .used_percent
                    .is_some_and(|used| (0.0..=100.0).contains(&used))
                    && self.quotas[index]
                        .as_ref()
                        .is_none_or(|(previous, _)| at >= *previous)
                {
                    self.quotas[index] = Some((at, window));
                }
            }
        }
        None
    }

    fn merge(&mut self, other: Self) {
        self.started = self
            .started
            .min(other.started)
            .or(self.started)
            .or(other.started);
        self.last_activity = self.last_activity.max(other.last_activity);
        self.account = self.account.take().or(other.account);
        self.counts.extend(other.counts);
        for (current, incoming) in self.quotas.iter_mut().zip(other.quotas) {
            if incoming.as_ref().map(|(at, _)| at) > current.as_ref().map(|(at, _)| at) {
                *current = incoming;
            }
        }
    }

    fn today_tokens(&self, today_start: i64, now: i64) -> Option<u64> {
        let today = self
            .counts
            .iter()
            .filter(|(at, _)| *at >= today_start && *at <= now)
            .map(|&(_, count)| count)
            .max()?;
        let before = self
            .counts
            .iter()
            .filter(|(at, _)| *at < today_start)
            .map(|&(_, count)| count)
            .max();
        let baseline =
            before.or_else(|| self.started.filter(|&at| at >= today_start).map(|_| 0))?;
        today.checked_sub(baseline)
    }
}

fn read_codex_session(reader: impl BufRead, now: i64) -> (Option<String>, CodexSession) {
    let mut id = None;
    let mut session = CodexSession::default();
    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("session_meta") && !line.contains("token_count") {
            continue;
        }
        if let Ok(record) = serde_json::from_str::<CodexLine>(&line) {
            let at = record
                .timestamp
                .as_deref()
                .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
                .map(|timestamp| timestamp.timestamp_millis());
            if at.is_none_or(|at| at <= now) {
                id = session.ingest(record, at).or(id);
            }
        }
    }
    (id, session)
}

fn quota(window: &(i64, RateWindow), now: i64, label: &str, minutes: i64) -> Option<AgentQuota> {
    let (at, window) = window;
    let used = window.used_percent?;
    if *at > now || now.saturating_sub(*at) >= minutes * 60_000 {
        return None;
    }
    let reset = match window.resets_at {
        Some(seconds) => {
            let reset = Utc.timestamp_opt(seconds, 0).single()?;
            if reset.timestamp_millis() <= now {
                return None;
            }
            Some(reset)
        }
        None => None,
    };
    Some(AgentQuota {
        label: label.into(),
        used_percent: used,
        remaining_percent: 100.0 - used,
        reset_at_ms: reset.map(|at| at.timestamp_millis()),
        reset_label: reset.map(|at| {
            at.with_timezone(&Local)
                .format("%m/%d %H:%M 重置")
                .to_string()
        }),
    })
}

fn codex_usage(
    sessions: &HashMap<String, CodexSession>,
    readable: bool,
    installed: bool,
    today_start: i64,
    now: i64,
) -> AgentUsage {
    let latest = sessions
        .iter()
        .filter_map(|(id, session)| {
            session
                .last_activity
                .filter(|&at| at <= now)
                .map(|at| ((at, id), session))
        })
        .max_by(|(a, _), (b, _)| a.cmp(b));
    let last_active_ms = latest.map(|((at, _), _)| at);
    let (primary, secondary) = latest.map_or((None, None), |((_, id), session)| {
        let same_account = |other_id: &String, other: &CodexSession| match &session.account {
            Some(account) => other.account.as_ref() == Some(account),
            None => other_id == id,
        };
        let latest_quota = |index: usize| {
            sessions
                .iter()
                .filter(|(other_id, other)| same_account(other_id, other))
                .filter_map(|(_, s)| s.quotas[index].as_ref())
                .max_by_key(|(at, _)| *at)
        };
        (
            latest_quota(0).and_then(|window| quota(window, now, "5h 额度", FIVE_HOURS)),
            latest_quota(1).and_then(|window| quota(window, now, "周额度", ONE_WEEK)),
        )
    });
    let today: Vec<_> = sessions
        .values()
        .filter(|s| {
            s.last_activity
                .is_some_and(|ms| (today_start..=now).contains(&ms))
        })
        .collect();
    let today_sessions = readable.then_some(today.len() as u32);
    let total_tokens = if readable {
        today.iter().try_fold(0u64, |sum, session| {
            sum.checked_add(session.today_tokens(today_start, now)?)
        })
    } else {
        None
    };
    let mut agent = usage(
        "codex",
        "Codex CLI",
        installed,
        today_sessions,
        total_tokens,
        last_active_ms,
        now,
    );
    agent.primary_quota = primary;
    agent.secondary_quota = secondary;
    agent
}

fn scan_codex(home: Option<&Path>, now: i64) -> AgentUsage {
    let codex = std::env::var_os("CODEX_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".codex")));
    let installed = find_binary("codex") || codex.as_ref().is_some_and(|p| p.is_dir());
    let today = Local::now().date_naive();
    // Use the first representable local time on days with a midnight offset change.
    let today_start = (0..24)
        .find_map(|hour| {
            Local
                .from_local_datetime(&today.and_hms_opt(hour, 0, 0)?)
                .earliest()
        })
        .map_or(now, |dt| dt.timestamp_millis());
    let mut sessions: HashMap<String, CodexSession> = HashMap::new();
    let mut readable = false;
    if let Some(codex) = codex {
        let root = codex.join("sessions");
        let mut files = Vec::new();
        collect_recent_files(&root, "jsonl", 4, &mut files);
        for (_, path) in files
            .into_iter()
            .filter(|(ms, _)| *ms >= today_start.min(now - ONE_WEEK * 60_000))
        {
            let Ok(file) = File::open(&path) else {
                continue;
            };
            let (id, session) = read_codex_session(BufReader::new(file), now);
            if session.last_activity.is_some() {
                readable = true;
                let id = id.unwrap_or_else(|| path.to_string_lossy().into_owned());
                sessions.entry(id).or_default().merge(session);
            }
        }
    }
    codex_usage(&sessions, readable, installed, today_start, now)
}

fn usage(
    id: &str,
    name: &str,
    installed: bool,
    today_sessions: Option<u32>,
    total_tokens: Option<u64>,
    last_active_ms: Option<i64>,
    now: i64,
) -> AgentUsage {
    let status =
        if last_active_ms.is_some_and(|ms| (0..15 * 60_000).contains(&now.saturating_sub(ms))) {
            "active"
        } else if last_active_ms.is_some() {
            "idle"
        } else if installed {
            "unknown"
        } else {
            "not_found"
        };
    let summary = match (today_sessions, total_tokens) {
        (Some(count), Some(tokens)) => format!("今日 {count} 会话 · {}", format_tokens(tokens)),
        (Some(count), None) => format!("今日 {count} 会话 · 用量未知"),
        (None, Some(tokens)) => format!("本机累计 {}", format_tokens(tokens)),
        (None, None) if installed => "使用量未知".into(),
        _ => "未检测到本机安装".into(),
    };
    AgentUsage {
        id: id.into(),
        name: name.into(),
        installed,
        status: status.into(),
        today_sessions,
        total_tokens,
        primary_quota: None,
        secondary_quota: None,
        last_active_ms,
        summary,
    }
}

fn claude_stats(stats: &serde_json::Value, date: &str) -> (Option<u32>, Option<u64>) {
    let sessions = stats["dailyActivity"]
        .as_array()
        .and_then(|days| days.iter().find(|day| day["date"].as_str() == Some(date)))
        .and_then(|day| day["sessionCount"].as_u64())
        .and_then(|count| u32::try_from(count).ok());
    let tokens = stats["modelUsage"]
        .as_object()
        .filter(|models| !models.is_empty())
        .and_then(|models| {
            models.values().try_fold(0u64, |sum, model| {
                sum.checked_add(model["inputTokens"].as_u64()?)?
                    .checked_add(model["outputTokens"].as_u64()?)
            })
        });
    (sessions, tokens)
}

fn scan_claude(home: Option<&Path>, now: i64) -> AgentUsage {
    let dir = home.map(|h| h.join(".claude"));
    let installed = find_binary("claude")
        || dir.as_ref().is_some_and(|path| {
            path.join("projects").is_dir() || path.join("stats-cache.json").is_file()
        });
    let mut last_active_ms = None;
    let (mut today_sessions, mut lifetime_tokens) = (None, None);
    if let Some(dir) = dir {
        if let Ok(raw) = fs::read_to_string(dir.join("stats-cache.json")) {
            if let Ok(stats) = serde_json::from_str(&raw) {
                let date = Local::now().format("%Y-%m-%d").to_string();
                (today_sessions, lifetime_tokens) = claude_stats(&stats, &date);
            }
        }
        let mut files = Vec::new();
        collect_recent_files(&dir.join("projects"), "jsonl", 2, &mut files);
        last_active_ms = files
            .iter()
            .map(|(ms, _)| *ms)
            .filter(|&ms| ms <= now)
            .max();
    }
    let mut agent = usage(
        "claude",
        "Claude Code",
        installed,
        today_sessions,
        None,
        last_active_ms,
        now,
    );
    agent.total_tokens = lifetime_tokens;
    if let Some(tokens) = lifetime_tokens {
        agent.summary = match today_sessions {
            Some(count) => format!("今日 {count} 会话 · 缓存累计 {}", format_tokens(tokens)),
            None => format!("缓存累计 {}", format_tokens(tokens)),
        };
    }
    agent
}

fn detected_agent(
    id: &str,
    name: &str,
    bins: &[&str],
    apps: &[&str],
    home: Option<&Path>,
    now: i64,
) -> AgentUsage {
    let installed = bins.iter().any(|binary| find_binary(binary))
        || cfg!(target_os = "macos")
            && apps.iter().any(|app| {
                Path::new("/Applications").join(app).is_dir()
                    || home.is_some_and(|dir| dir.join("Applications").join(app).is_dir())
            });
    usage(id, name, installed, None, None, None, now)
}

#[tauri::command]
pub async fn agents_usage_snapshot() -> Result<AgentsUsageSnapshot, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = home_dir();
        let home_ref = home.as_deref();
        let now = Utc::now().timestamp_millis();
        let agents = vec![
            scan_codex(home_ref, now),
            scan_claude(home_ref, now),
            detected_agent(
                "gemini",
                "Gemini / Antigravity",
                &["gemini", "antigravity"],
                &["Antigravity.app"],
                home_ref,
                now,
            ),
            detected_agent(
                "qoder",
                "Qoder",
                &["qodercli", "qoder"],
                &["Qoder.app"],
                home_ref,
                now,
            ),
            detected_agent(
                "cursor",
                "Cursor",
                &["cursor", "cursor-agent"],
                &["Cursor.app"],
                home_ref,
                now,
            ),
        ];
        AgentsUsageSnapshot {
            checked_at: now,
            agents,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_fixture(lines: &str) -> (String, CodexSession) {
        let (id, session) = read_codex_session(lines.as_bytes(), i64::MAX);
        (id.unwrap(), session)
    }

    #[test]
    fn codex_deduplicates_cumulative_counts_and_measures_local_day() {
        let fixture = r#"
{"timestamp":"2026-01-01T23:50:00Z","type":"session_meta","payload":{"id":"session-a","creator_account_id":"account-a"}}
{"timestamp":"2026-01-01T23:59:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":40}}}}
{"timestamp":"2026-01-02T00:05:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":70}}}}
{"timestamp":"2026-01-02T00:06:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":70}}}}
{"timestamp":"2026-01-02T00:07:00Z","type":"event_msg","payload":{"type":"token_count","info":null}}
{"timestamp":"2026-01-02T00:08:00Z","type":"event_msg","payload":{"type":"other","info":{"total_token_usage":{"total_tokens":999}}}}
{"truncated":
"#;
        let (id, session) = parse_fixture(fixture);
        let mut sessions = HashMap::from([(id.clone(), session)]);
        sessions
            .get_mut(&id)
            .unwrap()
            .merge(parse_fixture(fixture).1);
        let day = DateTime::parse_from_rfc3339("2026-01-02T00:00:00Z")
            .unwrap()
            .timestamp_millis();
        let now = day + 10 * 60_000;
        let report = codex_usage(&sessions, true, true, day, now);
        assert_eq!(report.today_sessions, Some(1));
        assert_eq!(report.total_tokens, Some(30));
        assert_eq!(report.status, "active");
        assert!(report.primary_quota.is_none());
        assert_eq!(
            codex_usage(&HashMap::new(), false, true, day, now).status,
            "unknown"
        );

        sessions
            .get_mut(&id)
            .unwrap()
            .counts
            .retain(|(at, _)| *at >= day);
        assert_eq!(
            codex_usage(&sessions, true, true, day, now).total_tokens,
            None
        );
    }

    #[test]
    fn codex_keeps_zero_and_full_quota_without_mixing_accounts() {
        let account_a = parse_fixture(
            r#"
{"timestamp":"2026-01-02T00:00:00Z","type":"session_meta","payload":{"id":"a","creator_account_id":"account-a"}}
{"timestamp":"2026-01-02T00:06:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":80,"window_minutes":300},"secondary":{"used_percent":70,"window_minutes":10080}}}}
"#,
        );
        let account_b = parse_fixture(
            r#"
{"timestamp":"2026-01-02T00:07:00Z","type":"session_meta","payload":{"id":"b","creator_account_id":"account-b"}}
{"timestamp":"2026-01-02T00:08:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":0}},"rate_limits":{"limit_id":"codex","primary":{"used_percent":100,"window_minutes":300,"resets_at":1767312900},"secondary":{"used_percent":0,"window_minutes":10080}}}}
{"timestamp":"2026-01-02T00:09:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"other","primary":{"used_percent":99,"window_minutes":300}}}}
"#,
        );
        let day = DateTime::parse_from_rfc3339("2026-01-02T00:00:00Z")
            .unwrap()
            .timestamp_millis();
        let now = day + 10 * 60_000;
        assert_eq!(account_b.1.today_tokens(day, now), Some(0));
        let sessions = HashMap::from([account_a, account_b]);
        let report = codex_usage(&sessions, true, true, day, now);
        assert_eq!(report.today_sessions, Some(2));
        let primary = report.primary_quota.unwrap();
        assert_eq!(primary.remaining_percent, 0.0);
        assert_eq!(primary.reset_at_ms, Some(1_767_312_900_000));
        assert!(primary.reset_label.is_some());
        let secondary = report.secondary_quota.unwrap();
        assert_eq!(secondary.remaining_percent, 100.0);
        assert_eq!(secondary.reset_at_ms, None);

        let after_reset = codex_usage(&sessions, true, true, day, primary.reset_at_ms.unwrap());
        assert!(after_reset.primary_quota.is_none());
        assert!(after_reset.secondary_quota.is_some());
    }

    #[test]
    fn claude_stats_preserve_zero_and_distinguish_missing_fields() {
        let stats = serde_json::json!({
            "dailyActivity": [{ "date": "2026-01-02", "sessionCount": 0 }],
            "modelUsage": { "model": { "inputTokens": 0, "outputTokens": 0 } }
        });
        assert_eq!(claude_stats(&stats, "2026-01-02"), (Some(0), Some(0)));
        assert_eq!(claude_stats(&stats, "2026-01-03"), (None, Some(0)));
        assert_eq!(
            claude_stats(&serde_json::json!({}), "2026-01-02"),
            (None, None)
        );
    }

    #[test]
    fn formats_token_counts_compactly() {
        assert_eq!(format_tokens(850), "850 tokens");
        assert_eq!(format_tokens(42_500), "42.5K tokens");
        assert_eq!(format_tokens(43_591_068), "43.6M tokens");
    }
}
