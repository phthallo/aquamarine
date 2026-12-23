package app.aquamarine.mobile

import java.io.File
import java.util.Locale
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureKindTest {
  // Gradle runs the tests in the folder of the app module.
  private val shared = JSONObject(File("../../../../src/capture_kinds.fixture.json").readText())

  @Test
  fun sortsFilesAsTheOtherCaptureBoxesDo() {
    val rows = shared.getJSONArray("kinds")
    for (at in 0 until rows.length()) {
      val row = rows.getJSONObject(at)
      assertEquals(row.toString(), row.getString("kind"), CaptureKind.of(row.getString("type"), row.getString("name")).name.lowercase(Locale.ROOT))
    }
  }

  @Test
  fun hasTheLimitsOfTheOtherCaptureBoxes() {
    val limits = shared.getJSONObject("limits")
    assertEquals(limits.getInt("things"), CaptureBox.FILES_MAX)
    assertEquals(limits.getLong("each"), CaptureBox.FILE_MAX)
    assertEquals(limits.getLong("together"), CaptureBox.SHARE_MAX)
  }

  @Test
  fun writesALengthInMinutesAndHours() {
    assertEquals(listOf("0:00", "1:08", "59:59", "1:00:05"), listOf(400L, 68_900L, 3_599_000L, 3_605_000L).map(::lengthText))
  }
}
