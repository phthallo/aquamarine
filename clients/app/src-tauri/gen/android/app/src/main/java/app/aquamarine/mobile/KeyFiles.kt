package app.aquamarine.mobile

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val NO_KEY = "the Android Keystore has no key for the key files"

// The Keystore has no key: unlike its other failures, this one never passes.
class KeyLost : UnrecoverableKeyException(NO_KEY)

// Encrypts the files that src/keys/store.rs keeps the device key, the
// session token and the pins in, with an AES key that never leaves the
// Android Keystore. Called from Rust over JNI (src/keys/android_keystore.rs).
object KeyFiles {
  private const val ALIAS = "aquamarine_key_files"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val TAG_BITS = 128

  private fun stored(): SecretKey? =
    KeyStore.getInstance("AndroidKeyStore").run {
      load(null)
      getKey(ALIAS, null) as SecretKey?
    }

  // Not bound to the screen lock: device workflows read the keys while the
  // phone is locked.
  private fun generate(strongBox: Boolean): SecretKey {
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
    if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) spec.setIsStrongBoxBacked(true)
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(spec.build())
      generateKey()
    }
  }

  // Only sealing makes the key, so a read never replaces a key that files
  // were sealed with. StrongBox where the phone has one, else the TEE.
  @Synchronized
  private fun keyForSealing(): SecretKey {
    stored()?.let { return it }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      try {
        return generate(strongBox = true)
      } catch (e: ProviderException) {
        // StrongBoxUnavailableException, or a StrongBox that refused the key.
      }
    }
    return generate(strongBox = false)
  }

  // The Keystore picks the IV. Returns the IV and the ciphertext with its tag.
  @JvmStatic
  fun seal(plain: ByteArray): Array<ByteArray> {
    try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, keyForSealing())
      val sealed = cipher.doFinal(plain)
      return arrayOf(cipher.iv, sealed)
    } finally {
      plain.fill(0)
    }
  }

  // Before Android 12, getKey also returns null while the Keystore can't be
  // reached, and nothing else tells the two apart.
  fun noKey(sdk: Int) = if (sdk >= Build.VERSION_CODES.S) KeyLost() else UnrecoverableKeyException(NO_KEY)

  @JvmStatic
  fun open(iv: ByteArray, sealed: ByteArray): ByteArray {
    val key = stored() ?: throw noKey(Build.VERSION.SDK_INT)
    return Cipher.getInstance(TRANSFORMATION).run {
      init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
      doFinal(sealed)
    }
  }
}
