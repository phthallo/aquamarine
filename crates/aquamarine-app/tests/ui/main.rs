//! Every app integration test, built as one binary. Run one file's tests with `cargo test -p aquamarine-app --test ui settings_theme::`.

mod common;

mod ai_bar;
mod app;
mod calendar;
mod extension_views;
mod fields;
mod focus;
mod models;
mod onboarding;
mod page;
mod page_tree;
mod palette;
mod projects;
mod publish;
mod routines;
mod search;
mod settings;
mod settings_account;
mod settings_account_key;
mod settings_ai;
mod settings_data;
mod settings_extensions;
mod settings_integrations;
mod settings_theme;
mod task_editor;
mod task_views;
mod tasks;
mod today;
mod workspace;
