// Seals and opens the key files with an AES key held in the Android
// Keystore, through KeyFiles.kt in gen/android over JNI. The calls run on
// the calling command thread and answer synchronously; a Tauri mobile
// plugin would schedule them on the main thread instead.
use jni::errors::Error as JniError;
use jni::objects::{JByteArray, JClass, JObject, JObjectArray, JString, JValue};
use jni::{JNIEnv, JavaVM};

pub(crate) enum Failure {
    // The Keystore key is gone, invalidated or does not open the file:
    // trying again cannot help.
    Lost(String),
    Other(String),
}

const CLASS: &str = "app.aquamarine.mobile.KeyFiles";

// What KeyFiles.open and KeyFiles.seal throw for a key that cannot open a
// file now or later. KeyFiles.open throws UnrecoverableKeyException when
// the Keystore has no key.
const LOST: [&str; 3] = [
    "javax/crypto/AEADBadTagException",
    "java/security/UnrecoverableKeyException",
    "android/security/keystore/KeyPermanentlyInvalidatedException",
];

// The IV and the ciphertext with its tag.
pub(crate) fn seal(plain: &[u8]) -> Result<(Vec<u8>, Vec<u8>), Failure> {
    call(CLASS, |env, class| {
        let input = env.byte_array_from_slice(plain)?;
        let out: JObjectArray = env.call_static_method(class, "seal", "([B)[[B", &[JValue::Object(&input)])?.l()?.into();
        let iv: JByteArray = env.get_object_array_element(&out, 0)?.into();
        let sealed: JByteArray = env.get_object_array_element(&out, 1)?.into();
        Ok((env.convert_byte_array(&iv)?, env.convert_byte_array(&sealed)?))
    })
}

pub(crate) fn open(iv: &[u8], sealed: &[u8]) -> Result<Vec<u8>, Failure> {
    call(CLASS, |env, class| {
        let iv = env.byte_array_from_slice(iv)?;
        let sealed = env.byte_array_from_slice(sealed)?;
        let plain: JByteArray = env
            .call_static_method(class, "open", "([B[B)[B", &[JValue::Object(&iv), JValue::Object(&sealed)])?
            .l()?
            .into();
        let bytes = env.convert_byte_array(&plain)?;
        // The Java copy is overwritten; the garbage collector frees it later.
        env.set_byte_array_region(&plain, 0, &vec![0i8; bytes.len()])?;
        Ok(bytes)
    })
}

// Calls into one of the app's Kotlin classes from the current thread.
pub(crate) fn call<T>(class_name: &str, f: impl FnOnce(&mut JNIEnv, &JClass) -> Result<T, JniError>) -> Result<T, Failure> {
    let context = ndk_context::android_context();
    // tao sets the context when the activity is created, before any
    // command runs, and keeps it for the life of the process.
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }.map_err(|e| Failure::Other(e.to_string()))?;
    let mut env = vm.attach_current_thread().map_err(|e| Failure::Other(e.to_string()))?;
    let app = unsafe { JObject::from_raw(context.context().cast()) };
    let result = env.with_local_frame(16, |env| {
        // A thread started in Rust finds only the system's classes by name,
        // so the app's own class comes from the app's class loader.
        let loader = env.call_method(&app, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?.l()?;
        let name = env.new_string(class_name)?;
        let class: JClass = env
            .call_method(&loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)])?
            .l()?
            .into();
        f(env, &class)
    });
    match result {
        Ok(value) => Ok(value),
        Err(JniError::JavaException) => Err(thrown(&mut env)),
        Err(e) => Err(Failure::Other(e.to_string())),
    }
}

// Clears the pending exception, which would abort the process at the next
// JNI call, and sorts it.
fn thrown(env: &mut JNIEnv) -> Failure {
    let exception = env.exception_occurred();
    let _ = env.exception_clear();
    let Ok(exception) = exception else { return Failure::Other("the Android Keystore failed".into()) };
    let text = env
        .call_method(&exception, "toString", "()Ljava/lang/String;", &[])
        .and_then(|s| s.l())
        .and_then(|s| env.get_string(&JString::from(s)).map(String::from))
        .unwrap_or_else(|_| {
            let _ = env.exception_clear();
            "the Android Keystore failed".into()
        });
    let lost = LOST.iter().any(|class| {
        env.is_instance_of(&exception, *class).unwrap_or_else(|_| {
            let _ = env.exception_clear();
            false
        })
    });
    let _ = env.delete_local_ref(exception);
    if lost { Failure::Lost(text) } else { Failure::Other(text) }
}
