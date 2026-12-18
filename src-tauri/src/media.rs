use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub track_id: Option<String>,
    pub instance: Option<String>,
    pub title: String,
    pub artist: String,
    pub source: String,
    pub playing: bool,
    pub seconds: Option<f64>,
    pub duration: Option<f64>,
    pub seek: bool,
    pub previous: bool,
    pub toggle: bool,
    pub next: bool,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Control {
    Previous,
    Toggle,
    Next,
}

impl Session {
    pub fn matches(&self, expected: &Self) -> bool {
        self.id == expected.id && self.instance == expected.instance && self.track_id == expected.track_id &&
            self.title == expected.title && self.artist == expected.artist &&
            self.duration == expected.duration && self.source == expected.source
    }
}

#[tauri::command]
pub async fn media_snapshot(interactive: Option<bool>) -> Result<Vec<Session>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::platform::media_snapshot(interactive.unwrap_or(false)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn media_control(expected: Session, action: Control) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::platform::media_control(&expected, action))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn media_seek(expected: Session, seconds: f64) -> Result<(), String> {
    if !seconds.is_finite() || !(0.0..=i32::MAX as f64).contains(&seconds) {
        return Err("Invalid playback position".into());
    }
    tauri::async_runtime::spawn_blocking(move || crate::platform::media_seek(&expected, seconds))
        .await
        .map_err(|error| error.to_string())?
}

pub const ARTWORK_LIMIT: u64 = 4 * 1024 * 1024;

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub fn bounded_bytes(reader: impl std::io::Read, limit: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

fn thumbnail(bytes: Vec<u8>) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use image::{ImageFormat, ImageReader, Limits};
    use std::io::Cursor;

    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let cover = reader.decode().ok()?.thumbnail(224, 224).into_rgb8();
    let mut output = Cursor::new(Vec::new());
    cover.write_to(&mut output, ImageFormat::Jpeg).ok()?;
    Some(format!(
        "data:image/jpeg;base64,{}",
        STANDARD.encode(output.into_inner())
    ))
}

#[tauri::command]
pub async fn media_artwork(id: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::platform::media_artwork(&id).and_then(thumbnail)
    })
    .await
    .ok()
    .flatten()
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_ms: Option<u64>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsSnapshot {
    pub available: bool,
    pub source: Option<String>,
    pub synced: bool,
    pub lines: Vec<LyricLine>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub transport: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevicesSnapshot {
    pub available: bool,
    pub can_switch: bool,
    pub devices: Vec<AudioDevice>,
    pub note: Option<String>,
}

pub fn parse_lrc(raw: &str) -> (bool, Vec<LyricLine>) {
    let mut offset_ms: i64 = 0;
    let mut synced_lines: Vec<LyricLine> = Vec::new();
    let mut plain_lines: Vec<LyricLine> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("[offset:").and_then(|s| s.strip_suffix(']')) {
            if let Ok(val) = rest.trim().parse::<i64>() {
                offset_ms = val;
            }
            continue;
        }
        let mut rest = trimmed;
        let mut stamps: Vec<u64> = Vec::new();
        while let Some(after_open) = rest.strip_prefix('[') {
            let Some(close_idx) = after_open.find(']') else {
                break;
            };
            let tag = &after_open[..close_idx];
            if let Some(ms) = parse_lrc_timestamp(tag) {
                stamps.push(ms);
                rest = &after_open[close_idx + 1..];
            } else {
                // Skip non-timestamp metadata tags like [ar:...], [ti:...]
                if stamps.is_empty() && close_idx + 1 == after_open.len() {
                    rest = "";
                }
                break;
            }
        }
        let text = rest.trim();
        if text.is_empty() {
            continue;
        }
        if !stamps.is_empty() {
            for ms in stamps {
                let adjusted = (ms as i64 + offset_ms).max(0) as u64;
                synced_lines.push(LyricLine {
                    time_ms: Some(adjusted),
                    text: text.to_string(),
                });
            }
        } else {
            plain_lines.push(LyricLine {
                time_ms: None,
                text: text.to_string(),
            });
        }
    }

    if !synced_lines.is_empty() {
        synced_lines.sort_by_key(|l| l.time_ms.unwrap_or(0));
        (true, synced_lines)
    } else {
        (false, plain_lines)
    }
}

fn parse_lrc_timestamp(tag: &str) -> Option<u64> {
    let (min_str, sec_part) = tag.split_once(':')?;
    let mins: u64 = min_str.trim().parse().ok()?;
    let (sec_str, frac_str) = match sec_part.split_once('.').or_else(|| sec_part.split_once(':')) {
        Some((s, f)) => (s, Some(f)),
        None => (sec_part, None),
    };
    let secs: u64 = sec_str.trim().parse().ok()?;
    let millis: u64 = match frac_str {
        Some(f) if f.len() == 1 => f.parse::<u64>().ok()? * 100,
        Some(f) if f.len() == 2 => f.parse::<u64>().ok()? * 10,
        Some(f) if f.len() >= 3 => f[..3].parse::<u64>().ok()?,
        _ => 0,
    };
    Some(mins * 60_000 + secs * 1_000 + millis)
}

fn sanitize_stem(input: &str) -> String {
    input
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            _ => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn find_local_lrc_in_dirs(
    dirs: &[std::path::PathBuf],
    title: &str,
    artist: &str,
) -> Option<(std::path::PathBuf, String)> {
    let clean_title = sanitize_stem(title);
    if clean_title.is_empty() {
        return None;
    }
    let clean_artist = sanitize_stem(artist);
    let mut targets = Vec::new();
    if !clean_artist.is_empty() {
        targets.push(format!("{clean_artist} - {clean_title}"));
        targets.push(format!("{clean_title} - {clean_artist}"));
    }
    targets.push(clean_title);

    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let is_lrc = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("lrc"));
            if !is_lrc {
                continue;
            }
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .map(sanitize_stem)
                .unwrap_or_default();
            if targets.iter().any(|t| t == &stem) {
                if let Ok(content) = std::fs::read_to_string(&path) {
                    if content.len() <= 256 * 1024 {
                        return Some((path, content));
                    }
                }
            }
        }
    }
    None
}

fn default_lyrics_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if let Some(custom) = std::env::var_os("OMNIISLAND_LYRICS_DIR") {
        dirs.push(std::path::PathBuf::from(custom));
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(std::path::PathBuf::from);
    if let Some(home) = home {
        dirs.push(home.join("Music").join("Lyrics"));
        dirs.push(home.join("Music"));
        dirs.push(home.join("Documents").join("Lyrics"));
    }
    dirs
}

#[cfg(target_os = "macos")]
fn query_apple_music_lyrics(source: &str) -> Option<String> {
    if source != "Apple Music" || !crate::platform::music_allowed() {
        return None;
    }
    let out = std::process::Command::new("/usr/bin/osascript")
        .args([
            "-e",
            "if application id \"com.apple.Music\" is not running then return \"\"\ntell application \"Music\" to if player state is playing or player state is paused then get lyrics of current track",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() || text == "missing value" {
        None
    } else {
        Some(text)
    }
}

#[cfg(not(target_os = "macos"))]
fn query_apple_music_lyrics(_source: &str) -> Option<String> {
    None
}

#[tauri::command]
pub async fn media_lyrics(title: String, artist: String, source: String) -> Result<LyricsSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dirs = default_lyrics_dirs();
        if let Some((_path, content)) = find_local_lrc_in_dirs(&dirs, &title, &artist) {
            let (synced, lines) = parse_lrc(&content);
            if !lines.is_empty() {
                return LyricsSnapshot {
                    available: true,
                    source: Some("Local LRC".into()),
                    synced,
                    lines,
                    note: None,
                };
            }
        }
        if let Some(raw) = query_apple_music_lyrics(&source) {
            let (synced, lines) = parse_lrc(&raw);
            if !lines.is_empty() {
                return LyricsSnapshot {
                    available: true,
                    source: Some("Apple Music".into()),
                    synced,
                    lines,
                    note: None,
                };
            }
        }
        LyricsSnapshot {
            available: false,
            source: None,
            synced: false,
            lines: Vec::new(),
            note: Some("未找到本机 .lrc 或播放器内置歌词".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

pub fn parse_macos_system_profiler_audio(json_text: &str) -> Vec<AudioDevice> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(json_text) else {
        return Vec::new();
    };
    let mut devices = Vec::new();
    let Some(groups) = val.get("SPAudioDataType").and_then(|v| v.as_array()) else {
        return devices;
    };
    for group in groups {
        let Some(items) = group.get("_items").and_then(|v| v.as_array()) else {
            continue;
        };
        for item in items {
            let has_output = item
                .get("coreaudio_device_output")
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
                > 0;
            if !has_output {
                continue;
            }
            let Some(name) = item.get("_name").and_then(|v| v.as_str()) else {
                continue;
            };
            let is_default = item
                .get("coreaudio_default_audio_output_device")
                .and_then(|v| v.as_str())
                .is_some_and(|s| s == "spaudio_yes");
            let transport = item
                .get("coreaudio_device_transport")
                .and_then(|v| v.as_str())
                .map(|s| s.trim_start_matches("coreaudio_device_type_").to_string());
            devices.push(AudioDevice {
                id: name.to_string(),
                name: name.to_string(),
                is_default,
                transport,
            });
        }
    }
    devices
}

pub fn parse_pactl_sinks(short_output: &str, default_sink: Option<&str>) -> Vec<AudioDevice> {
    short_output
        .lines()
        .filter_map(|line| {
            let mut cols = line.split('\t');
            let _idx = cols.next()?;
            let name = cols.next()?.trim();
            if name.is_empty() {
                return None;
            }
            Some(AudioDevice {
                id: name.to_string(),
                name: name.to_string(),
                is_default: default_sink.is_some_and(|d| d.trim() == name),
                transport: None,
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn find_switch_audio_source() -> Option<std::path::PathBuf> {
    for candidate in [
        "/opt/homebrew/bin/SwitchAudioSource",
        "/usr/local/bin/SwitchAudioSource",
    ] {
        let path = std::path::PathBuf::from(candidate);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn probe_output_devices() -> AudioDevicesSnapshot {
    if let Some(bin) = find_switch_audio_source() {
        let list_out = std::process::Command::new(&bin)
            .args(["-a", "-t", "output"])
            .output()
            .ok();
        let cur_out = std::process::Command::new(&bin)
            .args(["-c", "-t", "output"])
            .output()
            .ok();
        if let Some(out) = list_out.filter(|o| o.status.success()) {
            let current = cur_out
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default();
            let devices: Vec<AudioDevice> = String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(|name| AudioDevice {
                    id: name.to_string(),
                    name: name.to_string(),
                    is_default: name == current,
                    transport: None,
                })
                .collect();
            if !devices.is_empty() {
                return AudioDevicesSnapshot {
                    available: true,
                    can_switch: true,
                    devices,
                    note: None,
                };
            }
        }
    }

    if let Ok(out) = std::process::Command::new("/usr/sbin/system_profiler")
        .args(["SPAudioDataType", "-json"])
        .output()
    {
        if out.status.success() {
            let devices = parse_macos_system_profiler_audio(&String::from_utf8_lossy(&out.stdout));
            if !devices.is_empty() {
                return AudioDevicesSnapshot {
                    available: true,
                    can_switch: false,
                    devices,
                    note: Some("已读取本机输出设备；安装 SwitchAudioSource 后支持应用内一键切换".into()),
                };
            }
        }
    }

    AudioDevicesSnapshot {
        available: false,
        can_switch: false,
        devices: Vec::new(),
        note: Some("暂未检测到可用音频输出设备".into()),
    }
}

#[cfg(target_os = "linux")]
fn probe_output_devices() -> AudioDevicesSnapshot {
    let list_out = std::process::Command::new("pactl")
        .args(["list", "short", "sinks"])
        .output()
        .ok();
    let default_out = std::process::Command::new("pactl")
        .args(["get-default-sink"])
        .output()
        .ok();
    if let Some(out) = list_out.filter(|o| o.status.success()) {
        let def = default_out
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
        let devices = parse_pactl_sinks(&String::from_utf8_lossy(&out.stdout), def.as_deref());
        if !devices.is_empty() {
            return AudioDevicesSnapshot {
                available: true,
                can_switch: true,
                devices,
                note: None,
            };
        }
    }
    AudioDevicesSnapshot {
        available: false,
        can_switch: false,
        devices: Vec::new(),
        note: Some("未检测到 PulseAudio / PipeWire pactl 输出设备".into()),
    }
}

#[cfg(target_os = "windows")]
fn probe_output_devices() -> AudioDevicesSnapshot {
    let out = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_SoundDevice | Select-Object -ExpandProperty Name",
        ])
        .output()
        .ok();
    if let Some(out) = out.filter(|o| o.status.success()) {
        let devices: Vec<AudioDevice> = String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .enumerate()
            .map(|(i, name)| AudioDevice {
                id: name.to_string(),
                name: name.to_string(),
                is_default: i == 0,
                transport: None,
            })
            .collect();
        if !devices.is_empty() {
            return AudioDevicesSnapshot {
                available: true,
                can_switch: false,
                devices,
                note: Some("已读取音频设备；Windows 端请通过系统声音托盘切换默认输出".into()),
            };
        }
    }
    AudioDevicesSnapshot {
        available: false,
        can_switch: false,
        devices: Vec::new(),
        note: Some("暂未检测到可用音频输出设备".into()),
    }
}

#[tauri::command]
pub async fn media_output_devices() -> Result<AudioDevicesSnapshot, String> {
    tauri::async_runtime::spawn_blocking(probe_output_devices)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn media_set_output_device(device_id: String) -> Result<AudioDevicesSnapshot, String> {
    let target = device_id.trim().to_string();
    if target.is_empty() {
        return Err("无效的输出设备".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let bin = find_switch_audio_source()
                .ok_or_else(|| "当前环境未安装 SwitchAudioSource，无法切换输出设备".to_string())?;
            let status = std::process::Command::new(bin)
                .args(["-t", "output", "-s", &target])
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("切换音频输出设备失败".into());
            }
            Ok(probe_output_devices())
        }
        #[cfg(target_os = "linux")]
        {
            let status = std::process::Command::new("pactl")
                .args(["set-default-sink", &target])
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("切换音频输出设备失败".into());
            }
            Ok(probe_output_devices())
        }
        #[cfg(target_os = "windows")]
        {
            let _ = target;
            Err("Windows 端暂不支持应用内直接切换输出设备".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_synced_lrc_with_multi_timestamps_and_offset() {
        let raw = "[ti:Test]\n[offset:500]\n[00:10.00][00:30.25]Chorus\n[00:05.50]Intro\n";
        let (synced, lines) = parse_lrc(raw);
        assert!(synced);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].text, "Intro");
        assert_eq!(lines[0].time_ms, Some(6000));
        assert_eq!(lines[1].text, "Chorus");
        assert_eq!(lines[1].time_ms, Some(10500));
        assert_eq!(lines[2].time_ms, Some(30750));
    }

    #[test]
    fn controls_require_matching_player_and_track_but_allow_progress() {
        let expected = Session {
            id: "one".into(), instance: Some("instance".into()), track_id: Some("first".into()), title: "Sample".into(),
            artist: "Artist".into(), source: "Demo".into(), seconds: Some(3.0),
            duration: Some(120.0), playing: true, seek: true, previous: true, next: true, toggle: true,
        };
        let mut live = expected.clone();
        live.seconds = Some(4.0);
        assert!(live.matches(&expected));
        live.track_id = Some("second".into());
        assert!(!live.matches(&expected));
        live = expected.clone();
        live.id = "other".into();
        assert!(!live.matches(&expected));
        live = expected.clone();
        live.instance = Some("restarted".into());
        assert!(!live.matches(&expected));
        live = expected.clone();
        live.title = "Changed".into();
        assert!(!live.matches(&expected));
    }

    #[test]
    fn falls_back_to_unsynced_plain_lyrics() {
        let (synced, lines) = parse_lrc("Line one\n\nLine two\n");
        assert!(!synced);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].time_ms, None);
    }

    #[test]
    fn finds_local_lrc_matching_artist_and_title() {
        let dir = std::env::temp_dir().join(format!("omni-media-lrc-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("mkdir");
        let file = dir.join("M83 - Midnight City.lrc");
        std::fs::write(&file, "[00:01.00]Waiting in a car").expect("write lrc");
        let found = find_local_lrc_in_dirs(&[dir.clone()], "Midnight City", "M83");
        assert!(found.is_some());
        let missing = find_local_lrc_in_dirs(&[dir.clone()], "Unknown Song", "M83");
        assert!(missing.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_macos_system_profiler_and_pactl_audio_outputs() {
        let json = r#"{
          "SPAudioDataType": [{
            "_items": [
              { "_name": "MacBook Pro Speakers", "coreaudio_device_output": 2, "coreaudio_default_audio_output_device": "spaudio_yes", "coreaudio_device_transport": "coreaudio_device_type_builtin" },
              { "_name": "AirPods Pro", "coreaudio_device_output": 2, "coreaudio_device_transport": "coreaudio_device_type_bluetooth" },
              { "_name": "Built-in Mic", "coreaudio_device_input": 1 }
            ]
          }]
        }"#;
        let mac = parse_macos_system_profiler_audio(json);
        assert_eq!(mac.len(), 2);
        assert!(mac[0].is_default);
        assert_eq!(mac[1].name, "AirPods Pro");

        let pactl = "0\talsa_output.pci\tPipeWire\ts32le\tRUNNING\n1\tbluez_output.1\tPipeWire\ts16le\tIDLE\n";
        let linux = parse_pactl_sinks(pactl, Some("bluez_output.1"));
        assert_eq!(linux.len(), 2);
        assert!(!linux[0].is_default);
        assert!(linux[1].is_default);
    }
}
