use serde::Serialize;
use std::{
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use sysinfo::{Components, Networks, ProcessRefreshKind, ProcessesToUpdate, System};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    cpu: Option<f32>,
    memory: Option<f64>,
    transfer: Option<(f64, f64)>,
    temperature: Option<f32>,
    processes: Vec<(String, f32)>,
}

#[derive(Default)]
struct Sampler {
    system: System,
    networks: Networks,
    sensors: Components,
    last: Option<Instant>,
    network_time: Option<Instant>,
    processes_time: Option<Instant>,
}

impl Sampler {
    fn sample(&mut self, visible: bool, detail: bool) -> Sample {
        let now = Instant::now();
        let system = &mut self.system;
        system.refresh_cpu_usage();
        system.refresh_memory();
        let elapsed = |then: Instant| now.duration_since(then);
        // CPU and network rates need two real samples. Invalidate stale baselines after sleep.
        let cpu = self
            .last
            .replace(now)
            .map(elapsed)
            .filter(|d| *d >= sysinfo::MINIMUM_CPU_UPDATE_INTERVAL && *d < Duration::from_secs(60))
            .filter(|_| !system.cpus().is_empty())
            .map(|_| system.global_cpu_usage())
            .filter(|v| v.is_finite());
        let memory = (system.total_memory() > 0)
            .then(|| system.used_memory() as f64 * 100. / system.total_memory() as f64);
        let mut transfer = None;
        let mut temperature = None;
        let mut processes = Vec::new();
        if visible {
            self.networks.refresh(true);
            if let Some(seconds) = self
                .network_time
                .replace(now)
                .map(elapsed)
                .map(|d| d.as_secs_f64())
                .filter(|s| (0.2..10.).contains(s))
            {
                if !self.networks.is_empty() {
                    let (tx, rx) = self.networks.iter().fold((0., 0.), |(tx, rx), (_, n)| {
                        (tx + n.transmitted() as f64, rx + n.received() as f64)
                    });
                    transfer = Some((tx / seconds, rx / seconds));
                }
            }
            self.sensors.refresh(true);
            temperature = self
                .sensors
                .iter()
                .filter_map(|s| s.temperature())
                .filter(|v| v.is_finite())
                .max_by(f32::total_cmp);
        }
        if detail {
            system.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing().with_cpu(),
            );
            if self
                .processes_time
                .replace(now)
                .map(elapsed)
                .is_some_and(|d| {
                    d >= sysinfo::MINIMUM_CPU_UPDATE_INTERVAL && d < Duration::from_secs(10)
                })
            {
                processes = system
                    .processes()
                    .values()
                    .filter(|p| p.cpu_usage() > 0.)
                    .map(|p| (p.name().to_string_lossy().into_owned(), p.cpu_usage()))
                    .collect();
                processes.sort_by(|a, b| b.1.total_cmp(&a.1));
                processes.truncate(4);
            }
        }
        Sample {
            cpu,
            memory,
            transfer,
            temperature,
            processes,
        }
    }
}

#[tauri::command]
pub async fn monitor_sample(
    window: tauri::WebviewWindow,
    visible: bool,
    detail: bool,
) -> Result<Sample, String> {
    if window.label() != "main" {
        return Err("Invalid monitor caller".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        static SAMPLER: OnceLock<Mutex<Sampler>> = OnceLock::new();
        SAMPLER
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sample(visible, visible && detail)
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn no_rates_without_a_baseline() {
        let sample = super::Sampler::default().sample(false, false);
        assert!(sample.cpu.is_none() && sample.transfer.is_none());
        assert!(sample.temperature.is_none() && sample.processes.is_empty());
    }
}
