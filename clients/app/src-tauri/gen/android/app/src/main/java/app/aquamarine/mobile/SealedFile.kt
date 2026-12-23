package app.aquamarine.mobile

import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// A file sealed in blocks, so that it never has to fit in memory and any
// block can be read alone. Each file has a key of its own, which is used for
// one write only. A block's IV holds its number and whether it is the last,
// so blocks can't be moved or cut off unnoticed.
object SealedFile {
  const val BLOCK = 512 * 1024
  private const val TAG = 16

  class Block(val bytes: ByteArray, val last: Boolean)

  fun newKey() = ByteArray(32).also { SecureRandom().nextBytes(it) }

  // How many bytes `from` held, or null when they are more than `max`.
  fun write(key: ByteArray, from: InputStream, to: File, max: Long): Long? {
    to.outputStream().use { out ->
      var size = 0L
      var number = 0
      var block = from.block()
      while (true) {
        size += block.size
        if (size > max) return null
        val next = if (block.size < BLOCK) ByteArray(0) else from.block()
        out.write(cipher(Cipher.ENCRYPT_MODE, key, number, next.isEmpty()).doFinal(block))
        if (next.isEmpty()) break
        block = next
        number++
      }
      out.fd.sync()
      return size
    }
  }

  // Throws AEADBadTagException when the file isn't as it was written.
  fun read(key: ByteArray, from: File, number: Int): Block = RandomAccessFile(from, "r").use { file ->
    val start = number.toLong() * (BLOCK + TAG)
    val left = file.length() - start
    if (number < 0 || left < TAG) throw AEADBadTagException()
    val last = left <= BLOCK + TAG
    val sealed = ByteArray(minOf(left, (BLOCK + TAG).toLong()).toInt())
    file.seek(start)
    file.readFully(sealed)
    Block(cipher(Cipher.DECRYPT_MODE, key, number, last).doFinal(sealed), last)
  }

  private fun cipher(mode: Int, key: ByteArray, number: Int, last: Boolean): Cipher {
    val iv = ByteArray(12)
    for (i in 0..3) iv[7 + i] = (number shr (24 - 8 * i)).toByte()
    if (last) iv[11] = 1
    return Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG * 8, iv)) }
  }

  // The next block, shorter only at the end.
  private fun InputStream.block(): ByteArray {
    val bytes = ByteArray(BLOCK)
    var filled = 0
    while (filled < BLOCK) {
      val read = read(bytes, filled, BLOCK - filled)
      if (read < 0) break
      filled += read
    }
    return if (filled == BLOCK) bytes else bytes.copyOf(filled)
  }
}
