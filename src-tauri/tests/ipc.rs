//! IPC-level tests: invoke commands the way the WebView does (JSON bodies with
//! camelCase argument names) through Tauri's mock runtime. This catches
//! mismatches between `src/api/tauriApi.ts` and the Rust command signatures.
//!
//! Not built on Windows: tauri-build embeds the Common Controls v6 manifest
//! only into the app binary, so a test executable that links the Tauri runtime
//! fails to start there (`STATUS_ENTRYPOINT_NOT_FOUND`, seen on CI). The
//! argument naming checked here is platform-independent, so macOS CI covers it.
#![cfg(not(windows))]

use std::fs;
use std::sync::Arc;

use kidock_lib::infra::store::Store;
use kidock_lib::state::AppState;
use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{App, WebviewWindow, WebviewWindowBuilder};
use tempfile::TempDir;

fn app() -> (App<MockRuntime>, WebviewWindow<MockRuntime>) {
    let state = Arc::new(AppState::load(Store::open_in_memory().unwrap()).unwrap());
    let app = kidock_lib::with_commands(mock_builder().manage(state))
        .build(mock_context(noop_assets()))
        .unwrap();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (app, webview)
}

fn invoke(webview: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Result<Value, Value> {
    get_ipc_response(
        webview,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
            body: InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(|b| b.deserialize::<Value>().unwrap())
}

#[test]
fn project_lifecycle_over_ipc() {
    let dir = TempDir::new().unwrap();
    fs::create_dir(dir.path().join("docs")).unwrap();
    fs::write(dir.path().join("docs/a.md"), "# A").unwrap();
    let (_app, webview) = app();

    assert_eq!(invoke(&webview, "list_projects", json!({})), Ok(json!([])));

    let added = invoke(
        &webview,
        "add_project",
        json!({ "name": null, "path": dir.path().to_string_lossy() }),
    )
    .unwrap();
    let id = added["id"].as_i64().unwrap();
    assert_eq!(added["available"], json!(true));
    assert_eq!(
        added["name"],
        json!(dir.path().file_name().unwrap().to_string_lossy())
    );

    let listing = invoke(
        &webview,
        "list_dir",
        json!({ "projectId": id, "rel": "docs" }),
    )
    .unwrap();
    assert_eq!(
        listing,
        json!([{ "name": "a.md", "relPath": "docs/a.md", "kind": "markdown" }])
    );
    assert_eq!(
        invoke(
            &webview,
            "read_markdown",
            json!({ "projectId": id, "rel": "docs/a.md" })
        ),
        Ok(json!("# A"))
    );

    // Inbox commands (empty, since no watcher runs in this test).
    assert_eq!(invoke(&webview, "list_inbox", json!({})), Ok(json!([])));
    assert_eq!(
        invoke(&webview, "inbox_counts", json!({})),
        Ok(json!({ "total": 0, "byProject": [] }))
    );
    assert_eq!(
        invoke(
            &webview,
            "mark_read",
            json!({ "projectId": id, "rel": "docs/a.md" })
        ),
        Ok(json!(false))
    );
    assert_eq!(invoke(&webview, "mark_all_read", json!({})), Ok(json!(0)));

    // Last-read text: `null` until it is set.
    let file = json!({ "projectId": id, "rel": "docs/a.md" });
    assert_eq!(invoke(&webview, "last_read", file.clone()), Ok(Value::Null));
    assert_eq!(
        invoke(
            &webview,
            "set_last_read",
            json!({ "projectId": id, "rel": "docs/a.md", "content": "# A" })
        ),
        Ok(json!(true))
    );
    assert_eq!(invoke(&webview, "last_read", file), Ok(json!("# A")));

    // External links: only http(s) may leave the app.
    for url in ["javascript:alert(1)", "file:///etc/passwd"] {
        let err = invoke(&webview, "open_external", json!({ "url": url })).unwrap_err();
        assert_eq!(err["kind"], json!("InvalidPath"), "{url}");
    }

    // Copy: the argument is `text`. The mock app has no clipboard plugin, so a
    // well-formed call reaches the command and fails with `Io`.
    let err = invoke(&webview, "copy_text", json!({ "text": "npm test" })).unwrap_err();
    assert_eq!(err["kind"], json!("Io"));

    // Exclusions.
    let ex = invoke(&webview, "get_exclusions", json!({})).unwrap();
    assert_eq!(ex["patterns"], ex["defaults"]);
    assert_eq!(
        invoke(
            &webview,
            "set_exclusions",
            json!({ "patterns": ["scratch", " "] })
        ),
        Ok(json!(["scratch"]))
    );

    // Notification toggle.
    assert_eq!(
        invoke(&webview, "get_notifications_enabled", json!({})),
        Ok(json!(true))
    );
    assert_eq!(
        invoke(
            &webview,
            "set_notifications_enabled",
            json!({ "enabled": false })
        ),
        Ok(Value::Null)
    );
    assert_eq!(
        invoke(&webview, "get_notifications_enabled", json!({})),
        Ok(json!(false))
    );

    let err = invoke(
        &webview,
        "add_project",
        json!({ "name": "again", "path": dir.path().to_string_lossy() }),
    )
    .unwrap_err();
    assert_eq!(err["kind"], json!("AlreadyRegistered"));

    assert_eq!(
        invoke(&webview, "remove_project", json!({ "projectId": id })),
        Ok(Value::Null)
    );
    let err = invoke(&webview, "list_dir", json!({ "projectId": id, "rel": "" })).unwrap_err();
    assert_eq!(err["kind"], json!("ProjectNotFound"));
    assert!(dir.path().join("docs/a.md").exists());
}

/// Writes to the real system clipboard, so it is not run by default (it would
/// clobber the developer's clipboard and needs a desktop session). Run with
/// `cargo test --test ipc -- --ignored` to check the IPC → command → plugin →
/// OS chain end to end.
#[test]
#[ignore = "writes to the real system clipboard"]
fn copy_text_reaches_the_system_clipboard() {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    let state = Arc::new(AppState::load(Store::open_in_memory().unwrap()).unwrap());
    let app = kidock_lib::with_commands(
        mock_builder()
            .manage(state)
            .plugin(tauri_plugin_clipboard_manager::init()),
    )
    .build(mock_context(noop_assets()))
    .unwrap();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let text = format!("kidock copy check {}\n  indented", std::process::id());
    assert_eq!(
        invoke(&webview, "copy_text", json!({ "text": text })),
        Ok(Value::Null)
    );
    assert_eq!(app.clipboard().read_text().unwrap(), text);
}
