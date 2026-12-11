use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HourlySlot {
    pub time: String,
    pub temp_c: f64,
    pub code: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherSnapshot {
    pub city: String,
    pub condition: String,
    pub code: i32,
    pub temp_c: f64,
    pub feels_like_c: f64,
    pub high_c: f64,
    pub low_c: f64,
    pub humidity: i32,
    pub wind_kmh: f64,
    pub hourly: Vec<HourlySlot>,
    pub updated_at: i64,
}

pub fn describe_wmo(code: i32) -> &'static str {
    match code {
        0 => "晴朗",
        1 => "大部晴朗",
        2 => "多云",
        3 => "阴天",
        45 | 48 => "有雾",
        51 | 53 | 55 => "毛毛雨",
        56 | 57 => "冻毛毛雨",
        61 | 63 | 65 => "降雨",
        66 | 67 => "冻雨",
        71 | 73 | 75 | 77 => "降雪",
        80 | 81 | 82 => "阵雨",
        85 | 86 => "阵雪",
        95 | 96 | 99 => "雷暴",
        _ => "多变",
    }
}

#[derive(serde::Deserialize)]
struct IpGeo {
    city: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
}

#[derive(serde::Deserialize)]
struct GeoSearch {
    results: Option<Vec<GeoItem>>,
}

#[derive(serde::Deserialize)]
struct GeoItem {
    name: String,
    admin1: Option<String>,
    latitude: f64,
    longitude: f64,
}

#[derive(serde::Deserialize)]
struct ForecastResp {
    current: ForecastCurrent,
    daily: ForecastDaily,
    hourly: ForecastHourly,
}

#[derive(serde::Deserialize)]
struct ForecastCurrent {
    temperature_2m: f64,
    relative_humidity_2m: f64,
    apparent_temperature: f64,
    weather_code: i32,
    wind_speed_10m: f64,
}

#[derive(serde::Deserialize)]
struct ForecastDaily {
    temperature_2m_max: Vec<f64>,
    temperature_2m_min: Vec<f64>,
}

#[derive(serde::Deserialize)]
struct ForecastHourly {
    time: Vec<String>,
    temperature_2m: Vec<f64>,
    weather_code: Vec<i32>,
}

async fn resolve_location(client: &reqwest::Client, city: &str) -> Result<(String, f64, f64), String> {
    let trimmed = city.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
        if let Ok(resp) = client.get("https://ipwho.is/").send().await {
            if let Ok(geo) = resp.json::<IpGeo>().await {
                if let (Some(lat), Some(lon)) = (geo.latitude, geo.longitude) {
                    return Ok((geo.city.unwrap_or_else(|| "当前位置".into()), lat, lon));
                }
            }
        }
        if let Ok(resp) = client.get("https://ipapi.co/json/").send().await {
            if let Ok(geo) = resp.json::<IpGeo>().await {
                if let (Some(lat), Some(lon)) = (geo.latitude, geo.longitude) {
                    return Ok((geo.city.unwrap_or_else(|| "当前位置".into()), lat, lon));
                }
            }
        }
        return Err("自动定位失败，请在设置中指定城市名称".into());
    }

    let resp = client
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[("name", trimmed), ("count", "1"), ("language", "zh")])
        .send()
        .await
        .map_err(|_| "无法连接地理编码服务，请检查网络".to_string())?;
    let parsed: GeoSearch = resp
        .json()
        .await
        .map_err(|_| "城市解析失败".to_string())?;
    let item = parsed
        .results
        .and_then(|mut list| if list.is_empty() { None } else { Some(list.remove(0)) })
        .ok_or_else(|| format!("未找到城市「{trimmed}」"))?;
    let label = match item.admin1 {
        Some(admin) if admin != item.name && !admin.is_empty() => format!("{} · {}", item.name, admin),
        _ => item.name,
    };
    Ok((label, item.latitude, item.longitude))
}

#[tauri::command]
pub async fn weather_fetch(city: Option<String>) -> Result<WeatherSnapshot, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("OmniIsland/0.2")
        .build()
        .map_err(|e| e.to_string())?;

    let (label, lat, lon) = resolve_location(&client, city.as_deref().unwrap_or("")).await?;

    let resp = client
        .get("https://api.open-meteo.com/v1/forecast")
        .query(&[
            ("latitude", lat.to_string()),
            ("longitude", lon.to_string()),
            (
                "current",
                "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m".into(),
            ),
            ("hourly", "temperature_2m,weather_code".into()),
            ("daily", "temperature_2m_max,temperature_2m_min".into()),
            ("timezone", "auto".into()),
            ("forecast_days", "2".into()),
        ])
        .send()
        .await
        .map_err(|_| "无法连接天气服务，请检查网络".to_string())?;

    if !resp.status().is_success() {
        return Err(format!("天气服务返回状态 {}", resp.status()));
    }
    let data: ForecastResp = resp.json().await.map_err(|_| "天气数据解析失败".to_string())?;

    let now_hour = chrono::Local::now().format("%Y-%m-%dT%H").to_string();
    let mut start_idx = data
        .hourly
        .time
        .iter()
        .position(|t| t.starts_with(&now_hour))
        .unwrap_or(0);
    if start_idx + 1 < data.hourly.time.len() {
        start_idx += 1;
    }

    let mut hourly = Vec::new();
    for i in (start_idx..data.hourly.time.len()).step_by(3).take(4) {
        let short_time = data.hourly.time[i]
            .split('T')
            .nth(1)
            .unwrap_or(&data.hourly.time[i])
            .chars()
            .take(5)
            .collect();
        hourly.push(HourlySlot {
            time: short_time,
            temp_c: data.hourly.temperature_2m.get(i).copied().unwrap_or(data.current.temperature_2m),
            code: data.hourly.weather_code.get(i).copied().unwrap_or(data.current.weather_code),
        });
    }

    Ok(WeatherSnapshot {
        city: label,
        condition: describe_wmo(data.current.weather_code).into(),
        code: data.current.weather_code,
        temp_c: data.current.temperature_2m,
        feels_like_c: data.current.apparent_temperature,
        high_c: data.daily.temperature_2m_max.first().copied().unwrap_or(data.current.temperature_2m),
        low_c: data.daily.temperature_2m_min.first().copied().unwrap_or(data.current.temperature_2m),
        humidity: data.current.relative_humidity_2m.round() as i32,
        wind_kmh: data.current.wind_speed_10m,
        hourly,
        updated_at: chrono::Utc::now().timestamp_millis(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weather_code_descriptions_are_human_readable() {
        assert_eq!(describe_wmo(0), "晴朗");
        assert_eq!(describe_wmo(63), "降雨");
        assert_eq!(describe_wmo(95), "雷暴");
    }
}
