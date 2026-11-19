slint::include_modules!();

use slint::{ModelRc, StandardListViewItem, VecModel};

pub fn run() -> Result<(), slint::PlatformError> {
    let app = AppWindow::new()?;

    let notes: Vec<StandardListViewItem> =
        ["Groceries", "🎉 Party plan", "Reading list", "Trip to Hobart"]
            .into_iter()
            .map(StandardListViewItem::from)
            .collect();
    app.set_notes(ModelRc::new(VecModel::from(notes)));

    let weak = app.as_weak();
    app.on_save(move |title| {
        if let Some(app) = weak.upgrade() {
            app.set_status(format!("Saved \"{title}\"").into());
        }
    });
    let weak = app.as_weak();
    app.on_delete_confirmed(move || {
        if let Some(app) = weak.upgrade() {
            app.set_status("Note deleted".into());
        }
    });

    app.run()
}

#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
fn android_main(android_app: slint::android::AndroidApp) {
    slint::android::init(android_app).unwrap();
    run().unwrap();
}
