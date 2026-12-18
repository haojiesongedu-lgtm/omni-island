use super::{app_support_dir, modified_ms, resolve_source_kind, usage, AgentUsage};
use chrono::{DateTime, Local, TimeZone};
use serde::Deserialize;
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader, Read},
    path::Path,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    #[serde(alias = "session_id", alias = "conversationId")]
    session_id: String,
    #[serde(alias = "updatedAt", alias = "lastUpdated")]
    timestamp: String,
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default)]
    #[serde(rename = "isSidechain")]
    sidechain: bool,
}

#[derive(Default)]
struct Evidence {
    events: HashSet<String>,
    files: HashSet<String>,
    sources: [bool; 2],
    latest: Option<(i64, &'static str)>,
    file: Option<(i64, &'static str)>,
    entries: usize,
    bytes: u64,
    incomplete: bool,
}

impl Evidence {
    fn record(&mut self, event: Event, source: &'static str, now: i64) {
        let id = event.session_id.trim();
        if id.is_empty()
            || id.len() > 256
            || event.sidechain
            || !matches!(
                event.kind.as_deref(),
                None | Some("user" | "assistant" | "session" | "session_meta")
            )
        {
            return;
        }
        let Ok(time) = DateTime::parse_from_rfc3339(&event.timestamp) else {
            return;
        };
        let at = time.timestamp_millis();
        if at <= 0 || at > now {
            return;
        }
        self.latest = self.latest.max(Some((at, source)));
        if time.with_timezone(&Local).date_naive()
            == Local.timestamp_millis_opt(now).unwrap().date_naive()
        {
            self.sources[usize::from(source == "cli")] = true;
            self.events.insert(id.to_owned());
        }
    }

    // Only deserialize identity and time fields. Never retain or export transcript content.
    fn scan(
        &mut self,
        dir: &Path,
        depth: usize,
        source: &'static str,
        now: i64,
    ) -> std::io::Result<()> {
        if !dir.try_exists()? || dir.is_symlink() {
            return Ok(());
        }
        for entry in fs::read_dir(dir)? {
            self.entries += 1;
            if self.entries > 10000 {
                self.incomplete = true;
                break;
            }
            let entry = entry?;
            let path = entry.path();
            let ty = entry.file_type()?;
            if ty.is_dir() && depth > 0 && entry.file_name() != "subagents" {
                self.scan(&path, depth - 1, source, now)?;
                continue;
            }
            let ext = path.extension().and_then(|s| s.to_str());
            if !ty.is_file() || !matches!(ext, Some("pb" | "json" | "jsonl")) {
                continue;
            }
            let meta = entry.metadata()?;
            let Some(at) = modified_ms(&meta) else {
                continue;
            };
            if at > now || meta.len() == 0 {
                continue;
            }
            self.file = self.file.max(Some((at, source)));
            let today = Local.timestamp_millis_opt(now).unwrap().date_naive();
            let current = Local
                .timestamp_millis_opt(at)
                .single()
                .is_some_and(|t| t.date_naive() == today);
            if ext == Some("pb") {
                if current {
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        self.files.insert(stem.to_owned());
                    }
                }
                continue;
            }
            // Keep the recent window across local midnight.
            if !current && now - at >= 900_000 {
                continue;
            }
            if meta.len() > 32 * 1024 * 1024 - self.bytes {
                self.incomplete = true;
                continue;
            }
            self.bytes += meta.len();
            let reader = BufReader::new(fs::File::open(&path)?.take(meta.len()));
            if ext == Some("json") {
                if let Ok(event) = serde_json::from_reader(reader) {
                    self.record(event, source, now);
                }
            } else {
                for line in reader.split(b'\n') {
                    if let Ok(event) = serde_json::from_slice(&line?) {
                        self.record(event, source, now);
                    }
                }
            }
        }
        Ok(())
    }

    fn finish(self, id: &str, name: &str, desktop: bool, cli: bool, now: i64) -> AgentUsage {
        let count =
            (!self.incomplete && !self.events.is_empty()).then_some(self.events.len() as u32);
        let mut agent = usage(
            id,
            name,
            desktop || cli,
            count,
            None,
            self.latest.map(|v| v.0),
            now,
        );
        agent.activity_source = self.latest.map(|v| v.1);
        agent.today_files =
            (!self.incomplete && !self.files.is_empty()).then_some(self.files.len() as u32);
        agent.file_at_ms = self.file.map(|v| v.0);
        agent.file_source = self.file.map(|v| v.1);
        agent.session_source = count.map(|_| match self.sources {
            [true, true] => "both",
            [true, false] => "desktop",
            _ => "cli",
        });
        agent.stats_at_ms = agent.last_active_ms;
        agent.source_kind = resolve_source_kind(desktop, cli).into();
        agent
    }
}

pub(super) fn local_usage(
    home: Option<&Path>,
    id: &str,
    name: &str,
    desktop: bool,
    cli: bool,
    now: i64,
) -> AgentUsage {
    let mut data = Evidence::default();
    let (apps, folders, roots): (&[&str], &[&str], &[&str]) = match id {
        "claude" => (
            &["Claude"],
            &[
                "claude-code-sessions",
                "local-agent-mode-sessions",
                "sessions",
            ],
            &[".claude/projects", ".claude/sessions"],
        ),
        "gemini" => (
            &["Antigravity"],
            &["conversations"],
            &[".gemini/antigravity-cli/conversations"],
        ),
        _ => (
            &["Qoder", "Qoder CN", "com.qodercn.app.stable"],
            &["sessions", "conversations", "User/workspaceStorage"],
            &[".qoder/sessions", ".qoder/projects", ".qodercli/sessions"],
        ),
    };
    let mut truncated = false;
    let mut scan = |dir: &Path, depth, source| {
        if data.scan(dir, depth, source, now).is_err() {
            data.incomplete = true;
        }
    };
    for app in apps {
        if let Some(base) = app_support_dir(home, app) {
            for folder in folders {
                let dir = base.join(folder);
                if *folder == "User/workspaceStorage" {
                    if dir.is_symlink() {
                        continue;
                    }
                    match fs::read_dir(dir) {
                        Ok(entries) => {
                            for (index, entry) in entries.enumerate() {
                                if index >= 512 {
                                    truncated = true;
                                    break;
                                }
                                let Ok(entry) = entry else {
                                    truncated = true;
                                    continue;
                                };
                                if entry.file_type().is_ok_and(|ty| ty.is_dir()) {
                                    scan(&entry.path().join("chatSessions"), 0, "desktop");
                                }
                            }
                        }
                        Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
                        Err(_) => truncated = true,
                    }
                } else {
                    scan(&dir, 3, "desktop");
                }
            }
        }
    }
    if let Some(home) = home {
        if id == "gemini" {
            scan(
                &home.join(".gemini/antigravity/conversations"),
                0,
                "desktop",
            );
        }
        for root in roots {
            scan(&home.join(root), 2, "cli");
        }
    }
    data.incomplete |= truncated;
    data.finish(id, name, desktop, cli, now)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn synthetic_home_routes_each_desktop_and_cli() {
        let root = std::env::temp_dir().join(format!("island-routing-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let now = Local::now()
            .date_naive()
            .succ_opt()
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap();
        for (id, desktop, cli) in [
            (
                "claude",
                "Library/Application Support/Claude/claude-code-sessions/team",
                ".claude/projects/repo",
            ),
            (
                "gemini",
                ".gemini/antigravity/conversations",
                ".gemini/antigravity-cli/conversations",
            ),
            (
                "qoder",
                "Library/Application Support/Qoder/User/workspaceStorage/ws/chatSessions",
                ".qoder/sessions",
            ),
        ] {
            for (folder, key) in [(desktop, "a"), (cli, "b")] {
                let dir = root.join(folder);
                fs::create_dir_all(&dir).unwrap();
                let path = dir.join("session.json");
                fs::write(
                    &path,
                    serde_json::json!({"sessionId":key,"updatedAt":now.to_rfc3339()}).to_string(),
                )
                .unwrap();
                fs::File::options()
                    .write(true)
                    .open(path)
                    .unwrap()
                    .set_modified(now.into())
                    .unwrap();
            }
            let result = local_usage(Some(&root), id, id, false, false, now.timestamp_millis());
            assert_eq!(result.today_sessions, Some(2));
            assert_eq!(result.session_source, Some("both"));
            assert!(!result.installed);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn files_are_not_sessions_and_sources_merge_by_id() {
        let root = std::env::temp_dir().join(format!("island-signals-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let desktop = root.join("desktop");
        let cli = root.join("cli");
        for dir in [&desktop, &cli] {
            fs::create_dir(dir).unwrap();
            fs::write(dir.join("shared.pb"), "opaque").unwrap();
        }
        let now = Local::now()
            .date_naive()
            .succ_opt()
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap();
        let stamp = |dir: &Path| {
            for entry in fs::read_dir(dir).unwrap() {
                fs::File::options()
                    .write(true)
                    .open(entry.unwrap().path())
                    .unwrap()
                    .set_modified(now.into())
                    .unwrap();
            }
        };
        stamp(&desktop);
        stamp(&cli);
        let mut data = Evidence::default();
        for (dir, src) in [(&desktop, "desktop"), (&cli, "cli")] {
            data.scan(dir, 0, src, now.timestamp_millis()).unwrap();
        }
        let files = data.finish(
            "gemini",
            "Antigravity",
            false,
            false,
            now.timestamp_millis(),
        );
        assert_eq!(files.today_files, Some(1));
        assert_eq!(files.today_sessions, None);
        assert_eq!(files.last_active_ms, None);
        assert!(!files.installed);
        let event = |id: &str, delta: i64| {
            serde_json::json!({"sessionId":id,"timestamp":(now+chrono::Duration::milliseconds(delta)).to_rfc3339()}).to_string()
        };
        fs::write(desktop.join("a.json"), event("shared", -1)).unwrap();
        fs::write(
            cli.join("b.jsonl"),
            format!(
                "bad\n{}\n{}\n{}\n{}",
                event("shared", 0),
                event("new", 0),
                event("future", 1000),
                event("old", -172800000)
            ),
        )
        .unwrap();
        stamp(&desktop);
        stamp(&cli);
        for id in ["claude", "gemini", "qoder"] {
            let mut data = Evidence::default();
            data.scan(&cli, 0, "cli", now.timestamp_millis()).unwrap();
            data.scan(&desktop, 0, "desktop", now.timestamp_millis())
                .unwrap();
            let agent = data.finish(id, id, true, true, now.timestamp_millis());
            assert_eq!(agent.today_sessions, Some(2));
            assert_eq!(agent.session_source, Some("both"));
            assert_eq!(agent.activity_source, Some("cli"));
            assert_eq!(agent.status, "active");
            assert!(agent.primary_quota.is_none() && agent.secondary_quota.is_none());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
