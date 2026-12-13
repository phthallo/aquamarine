// The workspace folder on Android, in a folder picked with the system folder
// picker, through WorkspaceFolder.kt in gen/android over JNI. The webview
// names a folder by its tree URI and a path inside it (platform.ts,
// `androidFs`); WorkspaceFolder.kt refuses a tree the person did not pick.
use jni::objects::{JByteArray, JObject, JObjectArray, JString, JValue};
use jni::JNIEnv;
use serde::{Deserialize, Serialize};

use crate::keys::android_keystore::{call, Failure};

const CLASS: &str = "app.aquamarine.mobile.WorkspaceFolder";

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FolderOp {
    Pick,
    Keep { tree: String },
    Open { tree: String, path: String },
    Read { tree: String, path: String },
    Write { tree: String, path: String, text: Option<String>, bytes: Option<Vec<u8>> },
    Mkdir { tree: String, path: String },
    List { tree: String, path: String },
    Remove { tree: String, path: String },
    Rename { tree: String, from: String, to: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    is_directory: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Answer {
    None,
    Picked(Option<String>),
    Text(String),
    Entries(Vec<Entry>),
}

#[tauri::command(async)]
pub fn workspace_folder_op(op: FolderOp) -> Result<Answer, String> {
    call(CLASS, |env, class| {
        Ok(match &op {
            FolderOp::Pick => {
                let tree = env.call_static_method(class, "pick", "()Ljava/lang/String;", &[])?.l()?;
                Answer::Picked(optional_string(env, tree)?)
            }
            FolderOp::Keep { tree } => void(env, class, "keep", &[tree])?,
            FolderOp::Open { tree, path } => void(env, class, "open", &[tree, path])?,
            FolderOp::Mkdir { tree, path } => void(env, class, "mkdir", &[tree, path])?,
            FolderOp::Remove { tree, path } => void(env, class, "remove", &[tree, path])?,
            FolderOp::Rename { tree, from, to } => void(env, class, "rename", &[tree, from, to])?,
            FolderOp::Read { tree, path } => {
                let (tree, path) = (env.new_string(tree)?, env.new_string(path)?);
                let bytes: JByteArray = env
                    .call_static_method(class, "read", "(Ljava/lang/String;Ljava/lang/String;)[B", &[JValue::Object(&tree), JValue::Object(&path)])?
                    .l()?
                    .into();
                Answer::Text(String::from_utf8_lossy(&env.convert_byte_array(&bytes)?).into_owned())
            }
            FolderOp::Write { tree, path, text, bytes } => {
                let content: &[u8] = match (text, bytes) {
                    (Some(text), _) => text.as_bytes(),
                    (None, Some(bytes)) => bytes,
                    (None, None) => &[],
                };
                let (tree, path, content) = (env.new_string(tree)?, env.new_string(path)?, env.byte_array_from_slice(content)?);
                env.call_static_method(
                    class,
                    "write",
                    "(Ljava/lang/String;Ljava/lang/String;[B)V",
                    &[JValue::Object(&tree), JValue::Object(&path), JValue::Object(&content)],
                )?;
                Answer::None
            }
            FolderOp::List { tree, path } => {
                let (tree, path) = (env.new_string(tree)?, env.new_string(path)?);
                let list: JObjectArray = env
                    .call_static_method(class, "list", "(Ljava/lang/String;Ljava/lang/String;)[Ljava/lang/String;", &[JValue::Object(&tree), JValue::Object(&path)])?
                    .l()?
                    .into();
                let mut entries = Vec::new();
                for i in 0..env.get_array_length(&list)? {
                    let item = env.get_object_array_element(&list, i)?;
                    let text: String = env.get_string(<&JString>::from(&item))?.into();
                    // A large folder would fill the local reference table.
                    env.delete_local_ref(item)?;
                    // "d/name" or "f/name"; a name never holds "/".
                    if let Some((kind, name)) = text.split_once('/') {
                        entries.push(Entry { name: name.to_string(), is_directory: kind == "d" });
                    }
                }
                Answer::Entries(entries)
            }
        })
    })
    .map_err(|failure| match failure {
        Failure::Lost(text) | Failure::Other(text) => text,
    })
}

// Calls a static method that takes only strings and returns nothing.
fn void(env: &mut JNIEnv, class: &jni::objects::JClass, method: &str, args: &[&String]) -> jni::errors::Result<Answer> {
    let strings = args.iter().map(|a| env.new_string(a.as_str())).collect::<Result<Vec<_>, _>>()?;
    let values: Vec<JValue> = strings.iter().map(|s| JValue::Object(s.as_ref())).collect();
    let signature = format!("({})V", "Ljava/lang/String;".repeat(args.len()));
    env.call_static_method(class, method, signature, &values)?;
    Ok(Answer::None)
}

fn optional_string(env: &mut JNIEnv, object: JObject) -> jni::errors::Result<Option<String>> {
    if object.is_null() {
        return Ok(None);
    }
    let text = env.get_string(&JString::from(object))?.into();
    Ok(Some(text))
}
