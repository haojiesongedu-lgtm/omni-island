fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/macos_calendar.m");
        println!("cargo:rerun-if-changed=native/macos_transfer.m");
        println!("cargo:rerun-if-changed=native/macos_devices.m");
        println!("cargo:rustc-link-lib=framework=IOKit");
        println!("cargo:rustc-link-lib=framework=CoreBluetooth");
        println!("cargo:rustc-link-lib=framework=IOBluetooth");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        println!("cargo:rustc-link-lib=framework=Carbon");
        cc::Build::new()
            .file("native/macos_calendar.m")
            .file("native/macos_transfer.m")
            .file("native/macos_devices.m")
            .flag("-fobjc-arc")
            .compile("omni_macos_calendar");
        println!("cargo:rustc-link-lib=framework=EventKit");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
    }
    tauri_build::build();
}
