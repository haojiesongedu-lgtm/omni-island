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
    pub sampled_at_ms: i64,
    pub expires_at_ms: i64,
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
    pub source_kind: String,
    pub status: String,
    pub activity_source: Option<&'static str>,
    pub session_source: Option<&'static str>,
    pub token_source: Option<&'static str>,
    pub stats_at_ms: Option<i64>,
    pub daily_tokens: bool,
    pub today_sessions: Option<u32>,
    pub total_tokens: Option<u64>,
    pub quota_scope: Option<String>,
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

#[derive(Deserialize, Clone)]
struct RateWindow {
    used_percent: Option<f64>,
    window_minutes: Option<i64>,
    resets_at: Option<i64>,
}

#[derive(Default, Clone)]
struct CodexSession {
    started: Option<i64>,
    last_activity: Option<i64>,
    account: Option<String>,
    ambiguous: bool,
    damaged: bool,
    counts: Vec<(i64, u64)>,
    quotas: [Option<(i64, RateWindow)>; 2],
}

impl CodexSession {
    fn ingest(&mut self, line: CodexLine, at: Option<i64>) -> Option<String> {
        let payload = line.payload;
        if line.kind == "session_meta" {
            let prior_activity = self.last_activity.is_some();
            self.started = self.started.min(at).or(self.started).or(at);
            self.last_activity = self.last_activity.max(at);
            let account = payload
                .creator_account_id
                .filter(|id| !id.trim().is_empty());
            self.ambiguous |= prior_activity && self.account != account;
            self.account = account;
            if let (Some(id), Some(alias)) = (&payload.id, &payload.session_id) {
                self.ambiguous |= id != alias;
            }
            return payload
                .id
                .or(payload.session_id)
                .filter(|id| !id.trim().is_empty());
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
        self.ambiguous |= other.ambiguous || (self.account != other.account && self.account.is_some());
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
    for line in reader.lines() {
        let Ok(line) = line else {
            session.damaged = true;
            break;
        };
        if line.trim().is_empty() {
            continue;
        }
        if !line.contains("session_meta") && !line.contains("token_count") {
            // Validate the JSON envelope without retaining unrelated event contents.
            session.damaged |= serde_json::from_str::<serde::de::IgnoredAny>(&line).is_err();
            continue;
        }
        if let Ok(record) = serde_json::from_str::<CodexLine>(&line) {
            let at = record
                .timestamp
                .as_deref()
                .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
                .map(|timestamp| timestamp.timestamp_millis());
            session.damaged |= at.is_none()
                && (record.kind == "session_meta"
                    || record.payload.kind.as_deref() == Some("token_count"));
            if at.is_none_or(|at| at <= now) {
                if let Some(next) = session.ingest(record, at) {
                    session.ambiguous |= id.as_ref().is_some_and(|old| old != &next);
                    id = Some(next);
                }
            }
        } else {
            session.damaged = true;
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
        sampled_at_ms: *at,
        expires_at_ms: reset.map_or(i64::MAX, |at| at.timestamp_millis())
            .min(at.saturating_add(minutes * 60_000)),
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

fn codex_usage<K: Ord>(
    sessions: &HashMap<K, CodexSession>,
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
    let account = latest.and_then(|((at, _), session)| {
        let account = session.account.as_ref()?;
        (readable && sessions.values().filter(|s| s.last_activity == Some(at))
            .all(|s| !s.ambiguous && s.account.as_ref() == Some(account))).then_some(account)
    });
    let (primary, secondary) = account.map_or((None, None), |account| {
        let latest_quota = |index: usize| {
            sessions
                .iter()
                .filter(|(_, s)| !s.ambiguous && s.account.as_ref() == Some(account))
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
        "Codex",
        installed,
        today_sessions,
        total_tokens,
        last_active_ms,
        now,
    );
    // Correlate samples only within this process, without exposing account IDs.
    agent.quota_scope = account.map(|id| {
        use std::hash::{BuildHasher, RandomState};
        static KEY: std::sync::LazyLock<RandomState> = std::sync::LazyLock::new(RandomState::new);
        format!("{:016x}", KEY.hash_one(id))
    });
    agent.primary_quota = primary;
    agent.secondary_quota = secondary;
    agent
}

fn scan_codex(home: Option<&Path>, now: i64) -> AgentUsage {
    let has_desktop = desktop_installed(home, &["Codex.app"], &["Codex", "com.openai.codex"], &["Codex"], &["Codex"]);
    let codex = std::env::var_os("CODEX_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".codex")));
    let has_cli = find_binary("codex") || codex.as_ref().is_some_and(|p| p.is_dir());
    let installed = has_desktop || has_cli;
    let today = Local::now().date_naive();
    // Use the first representable local time on days with a midnight offset change.
    let today_start = (0..24)
        .find_map(|hour| {
            Local
                .from_local_datetime(&today.and_hms_opt(hour, 0, 0)?)
                .earliest()
        })
        .map_or(now, |dt| dt.timestamp_millis());
    let mut files = Vec::new();
    if let Some(codex) = codex {
        collect_recent_files(&codex.join("sessions"), "jsonl", 4, &mut files);
    }
    let mut agent = scan_codex_files(files, installed, today_start, now);
    agent.source_kind = resolve_source_kind(has_desktop, has_cli).into();
    agent
}

fn scan_codex_files(
    files: Vec<(i64, PathBuf)>,
    installed: bool,
    today_start: i64,
    now: i64,
) -> AgentUsage {
    let mut sessions: HashMap<(Option<String>, String), CodexSession> = HashMap::new();
    let mut uncertain = None;
    for (modified, path) in files {
        if modified < today_start.min(now - ONE_WEEK * 60_000) {
            continue;
        }
        let Ok(file) = File::open(&path) else {
            uncertain = uncertain.max(Some(modified.min(now)));
            continue;
        };
        let (id, session) = read_codex_session(BufReader::new(file), now);
        // Only session_meta sets started. A headless event can invalidate the latest
        // account, but cannot establish a separate session or a token baseline.
        if session.damaged || session.ambiguous || session.started.is_none() {
            // A partial read may omit newer events. Otherwise use the recorded activity.
            uncertain = uncertain.max(session.last_activity);
            if session.damaged || session.last_activity.is_none() {
                uncertain = uncertain.max(Some(modified.min(now)));
            }
            continue;
        }
        let key = (
            session.account.clone(),
            id.unwrap_or_else(|| path.to_string_lossy().into_owned()),
        );
        sessions.entry(key).or_default().merge(session);
    }
    let mut agent = codex_usage(&sessions, !sessions.is_empty(), installed, today_start, now);
    if uncertain.is_some() && uncertain >= agent.last_active_ms {
        agent.primary_quota = None;
        agent.secondary_quota = None;
        agent.quota_scope = None;
    }
    agent
}

fn resolve_source_kind(has_desktop: bool, has_cli: bool) -> &'static str {
    if has_desktop {
        "desktop"
    } else if has_cli {
        "cli"
    } else {
        "none"
    }
}

fn app_support_dir(home: Option<&Path>, name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        home.map(|h| h.join("Library/Application Support").join(name))
    }
    #[cfg(windows)]
    {
        std::env::var_os("APPDATA")
            .map(|p| PathBuf::from(p).join(name))
            .or_else(|| home.map(|h| h.join("AppData/Roaming").join(name)))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(|p| PathBuf::from(p).join(name))
            .or_else(|| home.map(|h| h.join(".config").join(name)))
    }
}

fn desktop_installed(
    home: Option<&Path>,
    mac_apps: &[&str],
    mac_support: &[&str],
    win_dirs: &[&str],
    linux_dirs: &[&str],
) -> bool {
    #[cfg(target_os = "macos")]
    {
        let _ = (win_dirs, linux_dirs);
        let has_app = mac_apps.iter().any(|app| {
            Path::new("/Applications").join(app).is_dir()
                || home.is_some_and(|h| h.join("Applications").join(app).is_dir())
        });
        let has_data = mac_support
            .iter()
            .any(|name| app_support_dir(home, name).is_some_and(|p| p.is_dir()));
        has_app || has_data
    }
    #[cfg(windows)]
    {
        let _ = (mac_apps, mac_support, linux_dirs);
        win_dirs
            .iter()
            .any(|name| app_support_dir(home, name).is_some_and(|p| p.is_dir()))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = (mac_apps, mac_support, win_dirs);
        linux_dirs
            .iter()
            .any(|name| app_support_dir(home, name).is_some_and(|p| p.is_dir()))
    }
}

fn latest_dir_activity(dir: &Path, now: i64) -> Option<i64> {
    let entries = fs::read_dir(dir).ok()?;
    let mut best: Option<i64> = None;
    for entry in entries.flatten().take(40) {
        if let Ok(meta) = entry.metadata() {
            if let Some(ms) = modified_ms(&meta) {
                if ms <= now && best.is_none_or(|b| ms > b) {
                    best = Some(ms);
                }
            }
        }
    }
    best
}

// A conversation file is a local activity signal, never an account quota.
fn conversations(dir: &Path, now: i64) -> Option<(u32, i64)> {
    let today = Local.timestamp_millis_opt(now).single()?.date_naive();
    let mut latest = None;
    let mut count = 0u32;
    for (index, entry) in fs::read_dir(dir).ok()?.enumerate() {
        if index >= 10000 {
            return None; // Never publish a truncated count.
        }
        let entry = entry.ok()?;
        if entry.path().extension().is_none_or(|ext| ext != "pb") {
            continue;
        }
        let meta = entry.metadata().ok()?;
        if !meta.is_file() || meta.len() == 0 {
            continue;
        }
        let ms = modified_ms(&meta)?;
        if ms > now {
            continue;
        }
        latest = latest.max(Some(ms));
        if Local.timestamp_millis_opt(ms).single()?.date_naive() == today {
            count += 1;
        }
    }
    Some((count, latest?))
}

fn preferred_conversations(root: &Path, now: i64) -> Option<(u32, i64, &'static str)> {
    [("antigravity", "desktop"), ("antigravity-cli", "cli")]
        .into_iter()
        .find_map(|(folder, source)| {
            conversations(&root.join(folder).join("conversations"), now)
                .map(|(count, at)| (count, at, source))
        })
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
        (None, Some(tokens)) => format!("本机今日 {}", format_tokens(tokens)),
        (None, None) if installed => "使用量未知".into(),
        _ => "未检测到本机安装".into(),
    };
    AgentUsage {
        id: id.into(),
        name: name.into(),
        installed,
        source_kind: if installed { "cli" } else { "none" }.into(),
        status: status.into(),
        activity_source: last_active_ms.map(|_| if id == "codex" { "local" } else { "desktop" }),
        session_source: today_sessions.map(|_| "local"),
        token_source: total_tokens.map(|_| "local"),
        daily_tokens: id == "codex",
        stats_at_ms: last_active_ms.filter(|_| id == "codex"),
        today_sessions,
        total_tokens,
        quota_scope: None,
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

fn daily_tokens(stats: &serde_json::Value, date: &str) -> Option<u64> {
    let mut days = stats["dailyModelTokens"].as_array()?.iter()
        .filter(|day| day["date"].as_str() == Some(date));
    let models = days.next()?["tokensByModel"].as_object()?;
    if days.next().is_some() || models.is_empty() {
        return None;
    }
    models.values().try_fold(0u64, |sum, n| sum.checked_add(n.as_u64()?))
}

fn scan_claude(home: Option<&Path>, now: i64) -> AgentUsage {
    let has_desktop = desktop_installed(home, &["Claude.app"], &["Claude"], &["Claude"], &["Claude"]);
    let dir = home.map(|h| h.join(".claude"));
    let has_cli = find_binary("claude")
        || dir.as_ref().is_some_and(|path| {
            path.join("projects").is_dir()
                || path.join("sessions").is_dir()
                || path.join("stats-cache.json").is_file()
        });
    let installed = has_desktop || has_cli;
    let desktop = app_support_dir(home, "Claude").and_then(|d| latest_dir_activity(&d, now));
    let mut files = Vec::new();
    if let Some(dir) = &dir {
        collect_recent_files(&dir.join("projects"), "jsonl", 2, &mut files);
    }
    let cli = files.iter().map(|(ms, _)| *ms).filter(|&ms| ms <= now).max();
    let mut agent = usage("claude", "Claude", installed, None, None, desktop.or(cli), now);
    agent.source_kind = resolve_source_kind(has_desktop, has_cli).into();
    agent.activity_source = desktop.map(|_| "desktop").or(cli.map(|_| "cli"));
    let cache = dir.and_then(|dir| {
        let file = File::open(dir.join("stats-cache.json")).ok()?;
        let meta = file.metadata().ok()?;
        let at = modified_ms(&meta)?;
        if !meta.is_file() || meta.len() > 8_388_608 || at > now {
            return None;
        }
        Some((at, serde_json::from_reader::<_, serde_json::Value>(file).ok()?))
    });
    if let Some((at, stats)) = cache {
        let date = Local.timestamp_millis_opt(now).unwrap().format("%Y-%m-%d").to_string();
        let (sessions, lifetime) = claude_stats(&stats, &date);
        let daily = daily_tokens(&stats, &date);
        agent.stats_at_ms = Some(at);
        agent.today_sessions = sessions;
        agent.session_source = sessions.map(|_| "cache");
        agent.total_tokens = daily.or(lifetime);
        agent.daily_tokens = daily.is_some();
        agent.token_source = agent.total_tokens.map(|_| "cache");
        if let Some(tokens) = agent.total_tokens {
            let period = if agent.daily_tokens { "今日" } else { "缓存累计" };
            agent.summary = format!("{period} {}", format_tokens(tokens));
        } else if let Some(count) = sessions {
            agent.summary = format!("今日 {count} 会话");
        }
    }
    agent
}

fn scan_antigravity(home: Option<&Path>, now: i64) -> AgentUsage {
    let has_desktop = desktop_installed(
        home,
        &["Antigravity.app", "Antigravity Context.app", "Gemini.app"],
        &["Antigravity", "AntigravityContextMeter", "com.google.GeminiMacOS"],
        &["Antigravity"],
        &["Antigravity"],
    );
    let has_cli = find_binary("agy")
        || find_binary("antigravity")
        || find_binary("gemini")
        || home.is_some_and(|h| h.join(".gemini").is_dir());
    let installed = has_desktop || has_cli;
    let sample = home.and_then(|h| preferred_conversations(&h.join(".gemini"), now));
    let desktop = app_support_dir(home, "Antigravity").and_then(|d| latest_dir_activity(&d, now));
    let activity = match sample {
        Some((_, at, "desktop")) => desktop.max(Some(at)),
        _ => desktop.or(sample.map(|s| s.1)),
    };
    let mut agent = usage("gemini", "Antigravity", installed, sample.map(|s| s.0), None, activity, now);
    agent.activity_source = desktop.map(|_| "desktop").or(sample.map(|s| s.2));
    agent.session_source = sample.map(|s| s.2);
    agent.stats_at_ms = sample.map(|s| s.1);
    agent.source_kind = resolve_source_kind(has_desktop, has_cli).into();
    agent
}

fn scan_qoder(home: Option<&Path>, now: i64) -> AgentUsage {
    let has_desktop = desktop_installed(
        home,
        &["Qoder CN.app", "Qoder.app"],
        &["com.qodercn.app.stable", "Qoder"],
        &["Qoder"],
        &["Qoder"],
    );
    let has_cli = find_binary("qodercli") || find_binary("qoder") || home.is_some_and(|h| h.join(".qoder").is_dir());
    let installed = has_desktop || has_cli;
    let last_active_ms = ["com.qodercn.app.stable", "Qoder"]
        .into_iter()
        .filter_map(|name| latest_dir_activity(&app_support_dir(home, name)?, now))
        .max();
    let mut agent = usage("qoder", "Qoder", installed, None, None, last_active_ms, now);
    agent.source_kind = resolve_source_kind(has_desktop, has_cli).into();
    agent
}

fn scan_cursor(home: Option<&Path>, now: i64) -> AgentUsage {
    let has_desktop = desktop_installed(home, &["Cursor.app"], &["Cursor"], &["Cursor"], &["Cursor"]);
    let has_cli = find_binary("cursor") || find_binary("cursor-agent");
    let installed = has_desktop || has_cli;
    let last_active_ms = app_support_dir(home, "Cursor").and_then(|d| latest_dir_activity(&d, now));
    let mut agent = usage("cursor", "Cursor", installed, None, None, last_active_ms, now);
    agent.source_kind = resolve_source_kind(has_desktop, has_cli).into();
    agent
}

#[tauri::command]
pub async fn agents_usage_snapshot() -> Result<AgentsUsageSnapshot, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = home_dir();
        let home_ref = home.as_deref();
        let now = Utc::now().timestamp_millis();
        let mut agents = vec![
            scan_claude(home_ref, now),
            scan_codex(home_ref, now),
            scan_antigravity(home_ref, now),
            scan_qoder(home_ref, now),
            scan_cursor(home_ref, now),
        ];
        agents.sort_by_key(|a| match (a.installed, a.source_kind.as_str()) {
            (true, "desktop") => 0,
            (true, _) => 1,
            _ => 2,
        });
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
            codex_usage(&HashMap::<String, _>::new(), false, true, day, now).status,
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

        let failed = codex_usage(&sessions, false, true, day, now);
        assert!(failed.primary_quota.is_none() && failed.secondary_quota.is_none());
        let mut unknown = sessions.clone();
        unknown.get_mut("b").unwrap().account = None;
        let hidden = codex_usage(&unknown, true, true, day, now);
        assert!(hidden.primary_quota.is_none() && hidden.secondary_quota.is_none());
        assert!(hidden.quota_scope.is_none());
        assert_eq!(secondary.expires_at_ms, day + (8 + ONE_WEEK) * 60_000);
        let after_reset = codex_usage(&sessions, true, true, day, primary.reset_at_ms.unwrap());
        assert!(after_reset.primary_quota.is_none());
        assert!(after_reset.secondary_quota.is_some());
    }

    #[test]
    fn scan_codex_isolates_bad_files_and_never_falls_back_across_accounts() {
        let root = std::env::temp_dir().join(format!("omni-scan-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let day = DateTime::parse_from_rfc3339("2026-01-02T00:00:00Z")
            .unwrap()
            .timestamp_millis();
        let now = day + 600_000;
        let write = |name: &str, content: &str| {
            let path = root.join(name);
            fs::write(&path, content).unwrap();
            path
        };
        let fixture = r#"{"timestamp":"2026-01-02T00:00:00Z","type":"session_meta","payload":{"id":"same","creator_account_id":"first"}}
{"timestamp":"2026-01-02T00:05:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":42}},"rate_limits":{"primary":{"used_percent":90,"window_minutes":300}}}}"#;
        let good = write("good", fixture);
        let scan = |time, path| {
            scan_codex_files(
                vec![(day + 300_000, good.clone()), (time, path)],
                true,
                day,
                now,
            )
        };
        let event = fixture.lines().nth(1).unwrap();
        let old = write("old-headless", &event.replace("00:05", "00:03"));
        let usage = scan(day + 180_000, old.clone());
        assert_eq!(
            (
                usage.today_sessions,
                usage.total_tokens,
                usage.primary_quota.map(|q| q.remaining_percent)
            ),
            (Some(1), Some(42), Some(10.0))
        );

        let newest = write("new-headless", &event.replace("00:05", "00:08"));
        let usage = scan(day + 480_000, newest.clone());
        assert_eq!(usage.today_sessions, Some(1));
        assert_eq!(usage.total_tokens, Some(42));
        assert!(usage.quota_scope.is_none());
        assert!(usage.primary_quota.is_none() && usage.secondary_quota.is_none());

        let alone = scan_codex_files(vec![(now, newest.clone())], true, day, now);
        assert_eq!(alone.today_sessions, None);
        assert_eq!(alone.total_tokens, None);
        assert_eq!(alone.status, "unknown");
        assert!(alone.quota_scope.is_none());
        assert!(alone.primary_quota.is_none() && alone.secondary_quota.is_none());

        // Metadata is sufficient even with the session_id alias, no ID, or no account.
        for meta in [
            fixture.replace(r#""id":"same""#, r#""session_id":"same""#),
            fixture.replace(r#""id":"same","#, ""),
            fixture.replace(r#","creator_account_id":"first""#, ""),
        ] {
            let report = scan_codex_files(vec![(now, write("legacy", &meta))], true, day, now);
            assert_eq!(report.today_sessions, Some(1));
            assert_eq!(report.total_tokens, Some(42));
            assert_eq!(
                report.primary_quota.is_some(),
                meta.contains("creator_account_id")
            );
        }

        let conflict = format!(
            "{}\n{}",
            fixture,
            fixture.lines().next().unwrap().replace("first", "second")
        );
        let broken = write("broken", "{\"type\":\"token_count\"");
        let invalid = write("invalid", &conflict.replace("00:05", "00:03"));
        let missing = root.join("missing");
        for path in [&broken, &invalid, &missing] {
            let usage = scan(day + 180_000, path.clone());
            assert_eq!(usage.today_sessions, Some(1));
            assert_eq!(usage.total_tokens, Some(42));
            assert_eq!(usage.primary_quota.unwrap().remaining_percent, 10.0);
        }
        let read_error = root.join("read_error");
        fs::write(&read_error, [0xff]).unwrap();
        let truncated = write("truncated", &format!("{fixture}\n{{"));
        for path in [
            broken,
            truncated,
            missing,
            read_error,
            write("conflict", &conflict.replace("00:05", "00:06")),
        ] {
            let usage = scan(now, path);
            assert_eq!(usage.today_sessions, Some(1));
            assert_eq!(usage.total_tokens, Some(42));
            assert!(usage.quota_scope.is_none() && usage.primary_quota.is_none());
        }
        let other = fixture
            .replace("first", "second")
            .replace("primary", "secondary")
            .replace("300}", "10080}");
        let tied = scan(now, write("tied", &other));
        assert!(tied.quota_scope.is_none());
        let usage = scan(now, write("later", &other.replace("00:05", "00:07")));
        assert_eq!(usage.today_sessions, Some(2));
        assert_eq!(usage.total_tokens, Some(84));
        assert!(usage.primary_quota.is_none() && usage.secondary_quota.is_some());
        let second = write("second", &other.replace("00:05", "00:07"));
        for (time, path, known) in [
            (day + 180_000, old, true),
            (
                day + 420_000,
                write("tie-headless", &event.replace("00:05", "00:07")),
                false,
            ),
            (day + 480_000, newest, false),
        ] {
            let files = vec![
                (time, path),
                (day + 420_000, second.clone()),
                (day + 300_000, good.clone()),
            ];
            let report = scan_codex_files(files, true, day, now);
            assert_eq!(report.today_sessions, Some(2));
            assert_eq!(report.total_tokens, Some(84));
            assert!(report.primary_quota.is_none());
            assert_eq!(report.secondary_quota.is_some(), known);
            assert_eq!(report.quota_scope.is_some(), known);
        }
        fs::remove_dir_all(root).unwrap();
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
    fn daily_cache_checks_dates_zero_and_overflow() {
        for (value, expected) in [(0u64, Some(2)), (u64::MAX, None)] {
            let stats = serde_json::json!({"dailyModelTokens": [
                {"date":"today","tokensByModel":{"a":value,"b":2}}
            ]});
            assert_eq!(daily_tokens(&stats, "today"), expected);
            assert_eq!(daily_tokens(&stats, "yesterday"), None);
        }
    }

    #[test]
    fn conversations_prefer_desktop_without_adding_cli() {
        let root = std::env::temp_dir().join(format!("island-pb-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        for (folder, expected) in [("antigravity-cli", "cli"), ("antigravity", "desktop")] {
            let dir = root.join(folder).join("conversations");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("noise.txt"), "x").unwrap();
            assert!(conversations(&dir, Utc::now().timestamp_millis()).is_none());
            fs::write(dir.join("sample.pb"), "x").unwrap();
            let (count, _, source) = preferred_conversations(&root, Utc::now().timestamp_millis()).unwrap();
            assert_eq!((count, source), (1, expected));
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn formats_token_counts_compactly() {
        assert_eq!(format_tokens(850), "850 tokens");
        assert_eq!(format_tokens(42_500), "42.5K tokens");
        assert_eq!(format_tokens(43_591_068), "43.6M tokens");
    }
}
