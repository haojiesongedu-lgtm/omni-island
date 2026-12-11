fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/macos_calendar.m");
        cc::Build::new()
            .file("native/macos_calendar.m")
            .flag("-fobjc-arc")
            .compile("omni_macos_calendar");
        println!("cargo:rustc-link-lib=framework=EventKit");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
    }
    tauri_build::build();
}
