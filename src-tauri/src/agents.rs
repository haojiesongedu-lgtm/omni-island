use chrono::{DateTime, Local, TimeZone, Utc};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQuota {
    pub label: String,
    pub used_percent: f64,
    pub reset_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub status: String, // "active" | "idle" | "not_found"
    pub today_sessions: u32,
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

fn is_today_ms(ms: i64) -> bool {
    let today = Local::now().date_naive();
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.with_timezone(&Local).date_naive() == today)
        .unwrap_or(false)
}

fn read_tail(path: &Path, max_bytes: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len > max_bytes {
        file.seek(SeekFrom::End(-(max_bytes as i64))).ok()?;
    }
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn format_reset(epoch_sec: i64) -> String {
    Utc.timestamp_opt(epoch_sec, 0)
        .single()
        .map(|dt| dt.with_timezone(&Local).format("%m/%d %H:%M 重置").to_string())
        .unwrap_or_default()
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
        if path.is_dir() {
            collect_recent_files(&path, ext, depth - 1, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some(ext) {
            if let Ok(meta) = entry.metadata() {
                if let Some(ms) = modified_ms(&meta) {
                    out.push((ms, path));
                }
            }
        }
    }
}

fn scan_codex(home: Option<&Path>) -> AgentUsage {
    let installed = find_binary("codex") || home.is_some_and(|h| h.join(".codex").is_dir());
    let mut today_sessions = 0u32;
    let mut total_tokens: Option<u64> = None;
    let mut primary_quota: Option<AgentQuota> = None;
    let mut secondary_quota: Option<AgentQuota> = None;
    let mut last_active_ms: Option<i64> = None;

    if let Some(codex_dir) = home.map(|h| h.join(".codex")) {
        let mut files = Vec::new();
        collect_recent_files(&codex_dir.join("sessions"), "jsonl", 4, &mut files);
        files.sort_by(|a, b| b.0.cmp(&a.0));
        if let Some((ms, _)) = files.first() {
            last_active_ms = Some(*ms);
        }
        today_sessions = files.iter().filter(|(ms, _)| is_today_ms(*ms)).count() as u32;

        // Parse latest session tail for real rate_limits & total_token_usage
        for (_, path) in files.iter().take(4) {
            if let Some(tail) = read_tail(path, 131_072) {
                for line in tail.lines().rev() {
                    if !line.contains("\"token_count\"") {
                        continue;
                    }
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
                        let payload = val.get("payload").unwrap_or(&val);
                        if total_tokens.is_none() {
                            total_tokens = payload
                                .pointer("/info/total_token_usage/total_tokens")
                                .and_then(|v| v.as_u64());
                        }
                        if primary_quota.is_none() {
                            if let Some(used) = payload.pointer("/rate_limits/primary/used_percent").and_then(|v| v.as_f64()) {
                                let mins = payload.pointer("/rate_limits/primary/window_minutes").and_then(|v| v.as_i64()).unwrap_or(300);
                                let resets = payload.pointer("/rate_limits/primary/resets_at").and_then(|v| v.as_i64());
                                let label = if mins <= 360 { "5h 额度" } else { "主窗口额度" }.to_string();
                                primary_quota = Some(AgentQuota {
                                    label,
                                    used_percent: used.clamp(0.0, 100.0),
                                    reset_label: resets.map(format_reset).filter(|s| !s.is_empty()),
                                });
                            }
                        }
                        if secondary_quota.is_none() {
                            if let Some(used) = payload.pointer("/rate_limits/secondary/used_percent").and_then(|v| v.as_f64()) {
                                let resets = payload.pointer("/rate_limits/secondary/resets_at").and_then(|v| v.as_i64());
                                secondary_quota = Some(AgentQuota {
                                    label: "周额度".into(),
                                    used_percent: used.clamp(0.0, 100.0),
                                    reset_label: resets.map(format_reset).filter(|s| !s.is_empty()),
                                });
                            }
                        }
                        if primary_quota.is_some() && total_tokens.is_some() {
                            break;
                        }
                    }
                }
            }
            if primary_quota.is_some() {
                break;
            }
        }
    }

    let now_ms = Utc::now().timestamp_millis();
    let status = if !installed {
        "not_found"
    } else if last_active_ms.is_some_and(|ms| now_ms - ms < 15 * 60 * 1000) {
        "active"
    } else {
        "idle"
    };
    let summary = if !installed {
        "未检测到本机安装".into()
    } else if let Some(q) = &primary_quota {
        format!("今日 {today_sessions} 会话 · {} {:.0}%", q.label, q.used_percent)
    } else if let Some(tok) = total_tokens {
        format!("今日 {today_sessions} 会话 · {}", format_tokens(tok))
    } else if today_sessions > 0 {
        format!("今日活跃 {today_sessions} 个会话")
    } else {
        "已安装，今日暂无会话".into()
    };

    AgentUsage {
        id: "codex".into(),
        name: "Codex CLI".into(),
        installed,
        status: status.into(),
        today_sessions,
        total_tokens,
        primary_quota,
        secondary_quota,
        last_active_ms,
        summary,
    }
}

fn scan_claude(home: Option<&Path>) -> AgentUsage {
    let installed = find_binary("claude") || home.is_some_and(|h| h.join(".claude").is_dir());
    let mut today_sessions = 0u32;
    let mut total_tokens: Option<u64> = None;
    let mut last_active_ms: Option<i64> = None;

    if let Some(claude_dir) = home.map(|h| h.join(".claude")) {
        let stats_path = claude_dir.join("stats-cache.json");
        if let Ok(raw) = fs::read_to_string(&stats_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(usage_map) = val.get("modelUsage").and_then(|v| v.as_object()) {
                    let sum: u64 = usage_map
                        .values()
                        .map(|m| {
                            m.get("inputTokens").and_then(|x| x.as_u64()).unwrap_or(0)
                                + m.get("outputTokens").and_then(|x| x.as_u64()).unwrap_or(0)
                        })
                        .sum();
                    if sum > 0 {
                        total_tokens = Some(sum);
                    }
                }
                let today_str = Local::now().format("%Y-%m-%d").to_string();
                if let Some(arr) = val.get("dailyActivity").and_then(|v| v.as_array()) {
                    for item in arr {
                        if item.get("date").and_then(|d| d.as_str()) == Some(today_str.as_str()) {
                            today_sessions = item
                                .get("sessionCount")
                                .and_then(|c| c.as_u64())
                                .unwrap_or(0) as u32;
                        }
                    }
                }
            }
        }

        let mut files = Vec::new();
        collect_recent_files(&claude_dir.join("projects"), "jsonl", 3, &mut files);
        collect_recent_files(&claude_dir.join("sessions"), "json", 2, &mut files);
        files.sort_by(|a, b| b.0.cmp(&a.0));
        if let Some((ms, _)) = files.first() {
            last_active_ms = Some(*ms);
        }
        if today_sessions == 0 {
            today_sessions = files.iter().filter(|(ms, _)| is_today_ms(*ms)).count() as u32;
        }
    }

    let now_ms = Utc::now().timestamp_millis();
    let status = if !installed {
        "not_found"
    } else if last_active_ms.is_some_and(|ms| now_ms - ms < 15 * 60 * 1000) {
        "active"
    } else {
        "idle"
    };
    let summary = if !installed {
        "未检测到本机安装".into()
    } else if let Some(tok) = total_tokens {
        format!("今日 {today_sessions} 会话 · {}", format_tokens(tok))
    } else if today_sessions > 0 {
        format!("今日活跃 {today_sessions} 个会话")
    } else {
        "已安装，今日暂无会话".into()
    };

    AgentUsage {
        id: "claude".into(),
        name: "Claude Code".into(),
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

fn scan_generic(id: &str, name: &str, bins: &[&str], dirs: &[&str], home: Option<&Path>) -> AgentUsage {
    let installed = bins.iter().any(|b| find_binary(b))
        || home.is_some_and(|h| dirs.iter().any(|d| h.join(d).is_dir()));
    let mut today_sessions = 0u32;
    let mut last_active_ms: Option<i64> = None;

    if let Some(h) = home {
        let mut files = Vec::new();
        for d in dirs {
            collect_recent_files(&h.join(d), "jsonl", 3, &mut files);
            collect_recent_files(&h.join(d), "json", 2, &mut files);
        }
        files.sort_by(|a, b| b.0.cmp(&a.0));
        if let Some((ms, _)) = files.first() {
            last_active_ms = Some(*ms);
        }
        today_sessions = files.iter().filter(|(ms, _)| is_today_ms(*ms)).count() as u32;
    }

    let now_ms = Utc::now().timestamp_millis();
    let status = if !installed {
        "not_found"
    } else if last_active_ms.is_some_and(|ms| now_ms - ms < 15 * 60 * 1000) {
        "active"
    } else {
        "idle"
    };
    let summary = if !installed {
        "未检测到本机安装".into()
    } else if let Some(ms) = last_active_ms {
        let ago = ((now_ms - ms).max(0) / 60_000) as i64;
        if ago < 60 {
            format!("{ago} 分钟前活跃")
        } else {
            DateTime::from_timestamp_millis(ms)
                .map(|dt| dt.with_timezone(&Local).format("最近活跃 %m/%d %H:%M").to_string())
                .unwrap_or_else(|| "已安装".into())
        }
    } else {
        "已安装，今日暂无记录".into()
    };

    AgentUsage {
        id: id.into(),
        name: name.into(),
        installed,
        status: status.into(),
        today_sessions,
        total_tokens: None,
        primary_quota: None,
        secondary_quota: None,
        last_active_ms,
        summary,
    }
}

#[tauri::command]
pub async fn agents_usage_snapshot() -> Result<AgentsUsageSnapshot, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = home_dir();
        let home_ref = home.as_deref();
        let agents = vec![
            scan_codex(home_ref),
            scan_claude(home_ref),
            scan_generic("gemini", "Gemini / Antigravity", &["gemini"], &[".gemini"], home_ref),
            scan_generic("qoder", "Qoder CLI", &["qodercli", "qoder"], &[".qoder", ".qoder-cn"], home_ref),
        ];
        AgentsUsageSnapshot {
            checked_at: Utc::now().timestamp_millis(),
            agents,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_token_counts_compactly() {
        assert_eq!(format_tokens(850), "850 tokens");
        assert_eq!(format_tokens(42_500), "42.5K tokens");
        assert_eq!(format_tokens(43_591_068), "43.6M tokens");
    }
}
