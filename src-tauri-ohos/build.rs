fn main() {
    // Build scripts execute on the host even when the library targets OHOS.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("ohos") {
        napi_build_ohos::setup();
        tauri_build::build();
    } else if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        // Vendored libgit2 without HTTPS does not pull this in transitively.
        println!("cargo:rustc-link-lib=advapi32");
    }
}
