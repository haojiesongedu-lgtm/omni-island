use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HourlySlot {
    pub time: String,
    pub temp_c: f64,
    pub code: i32,
    pub precip_prob: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailySlot {
    pub date: String,
    pub code: i32,
    pub condition: String,
    pub high_c: f64,
    pub low_c: f64,
}

#[derive(Debug, Clone, serde::Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherCityCandidate {
    pub id: u64,
    pub name: String,
    pub region: String,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherAlert {
    pub source: String,
    pub level: String, // "advisory" | "watch" | "warning"
    pub title: String,
    pub description: String,
    pub effective_until: Option<String>,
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
    pub wind_dir: String,
    pub pressure_hpa: i32,
    pub aqi: Option<i32>,
    pub uv_index: Option<f64>,
    pub sunrise: String,
    pub sunset: String,
    pub precip_hint: String,
    pub hourly: Vec<HourlySlot>,
    pub daily: Vec<DailySlot>,
    pub authoritative_alerts_available: bool,
    pub authoritative_alerts_source: Option<String>,
    pub authoritative_alerts_note: Option<String>,
    pub authoritative_alerts: Vec<WeatherAlert>,
    pub local_advisories: Vec<WeatherAlert>,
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

pub fn wind_compass(deg: f64) -> &'static str {
    let dirs = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
    let idx = (((deg % 360.0) + 360.0) % 360.0 / 45.0).round() as usize % 8;
    dirs[idx]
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
    id: u64,
    name: String,
    admin1: Option<String>,
    country: Option<String>,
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
    wind_direction_10m: Option<f64>,
    pressure_msl: Option<f64>,
}

#[derive(serde::Deserialize)]
struct ForecastDaily {
    time: Vec<String>,
    weather_code: Vec<i32>,
    temperature_2m_max: Vec<f64>,
    temperature_2m_min: Vec<f64>,
    sunrise: Option<Vec<String>>,
    sunset: Option<Vec<String>>,
}

#[derive(serde::Deserialize)]
struct ForecastHourly {
    time: Vec<String>,
    temperature_2m: Vec<f64>,
    weather_code: Vec<i32>,
    precipitation_probability: Option<Vec<i32>>,
}

#[derive(serde::Deserialize)]
struct AirQualityResp {
    current: Option<AirQualityCurrent>,
}

#[derive(serde::Deserialize)]
struct AirQualityCurrent {
    european_aqi: Option<f64>,
    uv_index: Option<f64>,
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
        return Err("自动定位失败，请在天气栏添加城市".into());
    }

    let item = search_locations(client, trimmed, "1")
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| format!("未找到城市「{trimmed}」"))?;
    let label = match item.admin1 {
        Some(admin) if admin != item.name && !admin.is_empty() => format!("{} · {}", item.name, admin),
        _ => item.name,
    };
    Ok((label, item.latitude, item.longitude))
}

async fn search_locations(client: &reqwest::Client, query: &str, count: &str) -> Result<Vec<GeoItem>, String> {
    let response = client
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[("name", query), ("count", count), ("language", "zh")])
        .send()
        .await
        .map_err(|_| "无法搜索城市，请检查网络".to_string())?
        .error_for_status()
        .map_err(|_| "城市搜索服务暂不可用，请重试".to_string())?;
    let data: GeoSearch = response.json().await.map_err(|_| "城市搜索解析失败".to_string())?;
    Ok(data.results.unwrap_or_default())
}

#[tauri::command]
pub async fn weather_search_city(query: String) -> Result<Vec<WeatherCityCandidate>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("OmniIsland/0.3")
        .build()
        .map_err(|e| e.to_string())?;

    let list = search_locations(&client, trimmed, "5")
        .await?
        .into_iter()
        .map(|item| {
            let region = [item.admin1, item.country]
                .into_iter()
                .flatten()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            WeatherCityCandidate {
                id: item.id,
                name: item.name,
                region,
                latitude: item.latitude,
                longitude: item.longitude,
            }
        })
        .collect();
    Ok(list)
}

#[tauri::command]
pub async fn weather_fetch(city: Option<String>, location: Option<WeatherCityCandidate>) -> Result<WeatherSnapshot, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("OmniIsland/0.3")
        .build()
        .map_err(|e| e.to_string())?;

    let (label, lat, lon) = if let Some(location) = location {
        if !(location.latitude.abs() <= 90.0 && location.longitude.abs() <= 180.0) {
            return Err("城市坐标无效，请重新添加城市".into());
        }
        let label = if location.region.is_empty() {
            location.name
        } else {
            format!("{} · {}", location.name, location.region)
        };
        (label, location.latitude, location.longitude)
    } else {
        resolve_location(&client, city.as_deref().unwrap_or("")).await?
    };

    let forecast_req = client
        .get("https://api.open-meteo.com/v1/forecast")
        .query(&[
            ("latitude", lat.to_string()),
            ("longitude", lon.to_string()),
            (
                "current",
                "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,pressure_msl".into(),
            ),
            ("hourly", "temperature_2m,weather_code,precipitation_probability".into()),
            ("daily", "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset".into()),
            ("timezone", "auto".into()),
            ("forecast_days", "6".into()),
        ])
        .send();

    let aqi_req = client
        .get("https://air-quality-api.open-meteo.com/v1/air-quality")
        .query(&[
            ("latitude", lat.to_string()),
            ("longitude", lon.to_string()),
            ("current", "european_aqi,uv_index".into()),
        ])
        .send();

    let resp = forecast_req
        .await
        .map_err(|_| "无法连接天气服务，请检查网络".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("天气服务返回状态 {}", resp.status()));
    }
    let data: ForecastResp = resp.json().await.map_err(|_| "天气数据解析失败".to_string())?;
    let aqi_res = aqi_req.await;

    let (aqi, uv_index) = match aqi_res {
        Ok(r) if r.status().is_success() => r
            .json::<AirQualityResp>()
            .await
            .ok()
            .and_then(|a| a.current)
            .map(|c| (c.european_aqi.map(|v| v.round() as i32), c.uv_index))
            .unwrap_or((None, None)),
        _ => (None, None),
    };

    let now_hour = chrono::Local::now().format("%Y-%m-%dT%H").to_string();
    let start_idx = data
        .hourly
        .time
        .iter()
        .position(|t| t.starts_with(&now_hour))
        .unwrap_or(0);

    let mut hourly = Vec::new();
    for i in start_idx..(start_idx + 8).min(data.hourly.time.len()) {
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
            precip_prob: data
                .hourly
                .precipitation_probability
                .as_ref()
                .and_then(|v| v.get(i).copied())
                .unwrap_or(0),
        });
    }

    let daily = (0..data.daily.time.len().min(5))
        .map(|i| {
            let code = data.daily.weather_code.get(i).copied().unwrap_or(0);
            DailySlot {
                date: data.daily.time[i].clone(),
                code,
                condition: describe_wmo(code).into(),
                high_c: data.daily.temperature_2m_max.get(i).copied().unwrap_or(data.current.temperature_2m),
                low_c: data.daily.temperature_2m_min.get(i).copied().unwrap_or(data.current.temperature_2m),
            }
        })
        .collect();

    let next_rain = hourly.iter().find(|s| s.precip_prob >= 45);
    let precip_hint = match next_rain {
        Some(slot) => format!("{} 前后降水概率 {}%", slot.time, slot.precip_prob),
        None => "未来几小时降水概率较低".into(),
    };

    let short_clock = |s: Option<&Vec<String>>| -> String {
        s.and_then(|v| v.first())
            .and_then(|t| t.split('T').nth(1))
            .map(|c| c.chars().take(5).collect())
            .unwrap_or_else(|| "–:––".into())
    };

    let (authoritative_alerts_available, authoritative_alerts_source, authoritative_alerts_note, authoritative_alerts) =
        fetch_authoritative_alerts(&client, lat, lon).await;
    let local_advisories = compute_local_advisories(
        data.current.temperature_2m,
        data.current.weather_code,
        data.current.wind_speed_10m,
        aqi,
        uv_index,
        &hourly,
    );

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
        wind_dir: wind_compass(data.current.wind_direction_10m.unwrap_or(0.0)).into(),
        pressure_hpa: data.current.pressure_msl.unwrap_or(1013.0).round() as i32,
        aqi,
        uv_index,
        sunrise: short_clock(data.daily.sunrise.as_ref()),
        sunset: short_clock(data.daily.sunset.as_ref()),
        precip_hint,
        hourly,
        daily,
        authoritative_alerts_available,
        authoritative_alerts_source,
        authoritative_alerts_note,
        authoritative_alerts,
        local_advisories,
        updated_at: chrono::Utc::now().timestamp_millis(),
    })
}

pub fn is_nws_region(lat: f64, lon: f64) -> bool {
    (18.0..=72.0).contains(&lat) && (-180.0..=-64.0).contains(&lon)
}

#[derive(serde::Deserialize)]
struct NwsResponse {
    features: Option<Vec<NwsFeature>>,
}

#[derive(serde::Deserialize)]
struct NwsFeature {
    properties: Option<NwsProperties>,
}

#[derive(serde::Deserialize)]
struct NwsProperties {
    event: Option<String>,
    severity: Option<String>,
    headline: Option<String>,
    expires: Option<String>,
}

async fn fetch_authoritative_alerts(
    client: &reqwest::Client,
    lat: f64,
    lon: f64,
) -> (bool, Option<String>, Option<String>, Vec<WeatherAlert>) {
    if !is_nws_region(lat, lon) {
        return (
            false,
            None,
            Some("当前地区暂未接入权威气象预警源".into()),
            Vec::new(),
        );
    }

    let url = format!("https://api.weather.gov/alerts/active?point={lat:.4},{lon:.4}");
    let resp = client
        .get(&url)
        .header("Accept", "application/geo+json")
        .timeout(Duration::from_secs(4))
        .send()
        .await;

    let Ok(resp) = resp else {
        return (
            false,
            None,
            Some("权威气象预警源暂不可达".into()),
            Vec::new(),
        );
    };
    if !resp.status().is_success() {
        return (
            false,
            None,
            Some("当前地区暂未接入权威气象预警源".into()),
            Vec::new(),
        );
    }
    let Ok(parsed) = resp.json::<NwsResponse>().await else {
        return (
            false,
            None,
            Some("权威气象预警解析失败".into()),
            Vec::new(),
        );
    };

    let alerts = parsed
        .features
        .unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.properties)
        .take(5)
        .map(|p| {
            let sev = p.severity.unwrap_or_default().to_lowercase();
            let level = if sev == "extreme" || sev == "severe" {
                "warning"
            } else if sev == "moderate" {
                "watch"
            } else {
                "advisory"
            };
            WeatherAlert {
                source: "NOAA / NWS".into(),
                level: level.into(),
                title: p.event.unwrap_or_else(|| "气象预警".into()),
                description: p.headline.unwrap_or_default(),
                effective_until: p.expires,
            }
        })
        .collect();

    (true, Some("NOAA / NWS".into()), None, alerts)
}

pub fn compute_local_advisories(
    temp_c: f64,
    code: i32,
    wind_kmh: f64,
    aqi: Option<i32>,
    uv_index: Option<f64>,
    hourly: &[HourlySlot],
) -> Vec<WeatherAlert> {
    let mut out = Vec::new();
    if code >= 95 {
        out.push(WeatherAlert {
            source: "本地阈值提示".into(),
            level: "warning".into(),
            title: "雷暴天气提示".into(),
            description: "当前预报存在雷暴活动，外出请注意防雷避雨。".into(),
            effective_until: None,
        });
    }
    if temp_c >= 35.0 {
        out.push(WeatherAlert {
            source: "本地阈值提示".into(),
            level: "warning".into(),
            title: "高温提示".into(),
            description: format!("当前气温 {:.0}°C，注意防暑降温。", temp_c),
            effective_until: None,
        });
    } else if temp_c <= 0.0 {
        out.push(WeatherAlert {
            source: "本地阈值提示".into(),
            level: "advisory".into(),
            title: "低温结冰提示".into(),
            description: format!("当前气温 {:.0}°C，注意防寒与路面结冰。", temp_c),
            effective_until: None,
        });
    }
    if wind_kmh >= 45.0 {
        out.push(WeatherAlert {
            source: "本地阈值提示".into(),
            level: "watch".into(),
            title: "大风提示".into(),
            description: format!("风速约 {:.0} km/h，注意高空坠物与出行安全。", wind_kmh),
            effective_until: None,
        });
    }
    if let Some(peak) = hourly.iter().max_by_key(|s| s.precip_prob) {
        if peak.precip_prob >= 70 {
            out.push(WeatherAlert {
                source: "本地阈值提示".into(),
                level: "advisory".into(),
                title: "强降水概率提示".into(),
                description: format!("{} 附近降水概率达 {}%，建议携带雨具。", peak.time, peak.precip_prob),
                effective_until: None,
            });
        }
    }
    if let Some(uv) = uv_index {
        if uv >= 8.0 {
            out.push(WeatherAlert {
                source: "本地阈值提示".into(),
                level: "advisory".into(),
                title: "强紫外线提示".into(),
                description: format!("当前紫外线指数 {:.1}，建议做好防晒。", uv),
                effective_until: None,
            });
        }
    }
    if let Some(score) = aqi {
        if score >= 80 {
            out.push(WeatherAlert {
                source: "本地阈值提示".into(),
                level: "advisory".into(),
                title: "空气质量偏高提示".into(),
                description: format!("当前 EU AQI 为 {score}，敏感人群减少户外剧烈运动。"),
                effective_until: None,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "uses public Open-Meteo services"]
    fn public_cities_resolve_and_load_forecasts() {
        tauri::async_runtime::block_on(async {
            for (query, id) in [("北京", 1816670), ("Tokyo", 1850147)] {
                let candidates = weather_search_city(query.into()).await.expect("city search");
                let selected = candidates
                    .into_iter()
                    .find(|candidate| candidate.id == id)
                    .expect("public city candidate");
                let forecast = weather_fetch(None, Some(selected)).await.expect("pinned forecast");
                assert!(forecast.temp_c.is_finite());
                assert!(!forecast.daily.is_empty());
            }
            assert!(weather_search_city("zzqnotacityqzz".into())
                .await
                .expect("empty city search")
                .is_empty());
        });
    }

    #[test]
    fn weather_code_descriptions_are_human_readable() {
        assert_eq!(describe_wmo(0), "晴朗");
        assert_eq!(describe_wmo(63), "降雨");
        assert_eq!(describe_wmo(95), "雷暴");
        assert_eq!(wind_compass(45.0), "东北");
    }

    #[test]
    fn local_advisories_trigger_only_above_thresholds_and_mark_local_source() {
        let calm = vec![HourlySlot {
            time: "14:00".into(),
            temp_c: 22.0,
            code: 0,
            precip_prob: 10,
        }];
        assert!(compute_local_advisories(22.0, 0, 12.0, Some(25), Some(3.0), &calm).is_empty());

        let stormy = vec![HourlySlot {
            time: "16:00".into(),
            temp_c: 36.0,
            code: 95,
            precip_prob: 85,
        }];
        let advisories = compute_local_advisories(36.0, 95, 50.0, Some(90), Some(9.2), &stormy);
        assert!(advisories.len() >= 5);
        assert!(advisories.iter().all(|a| a.source == "本地阈值提示"));
    }

    #[test]
    fn nws_region_distinguishes_us_from_non_us_coordinates() {
        assert!(is_nws_region(37.7749, -122.4194)); // San Francisco
        assert!(!is_nws_region(39.9042, 116.4074)); // Beijing
        assert!(!is_nws_region(35.6762, 139.6503)); // Tokyo
    }
}
