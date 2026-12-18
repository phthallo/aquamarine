package app.aquamarine.mobile

import android.content.Context
import android.os.IBinder
import android.os.Parcel
import org.json.JSONObject

// Live pen ink from the Supernote firmware's pen service, which paints under
// the nib in a layer above the app, as fast as Ratta's own notes app does.
// The page still gets the pen's events and keeps the stroke; this ink only
// stands in while it is drawn, and the page clears it (src/canvas/firmware_ink.ts).
//
// Ratta does not document the service. The contract here (service name,
// interface token, transaction codes, parcel layout) is the one reimplemented
// in plateaukao/supernote_draw (SupernoteInk.kt) and philips/inkread
// (eink/SupernoteInk.kt). Off a Supernote the service is missing, and every
// call does nothing.
object FirmwareInk {
  private val NAMES = arrayOf("service_myservice", "service.myservice")
  private const val TOKEN = "android.demo.IMyService"
  private const val CALLER = "aquamarine"

  private const val APP_INFO = 0
  private const val DISABLED_AREAS = 1
  private const val PEN = 2
  private const val DRAW_BUFFER = 6

  private const val NEEDLE = 10
  // One disabled area with this right and bottom edge turns the ink off
  // everywhere, and 18888 turns it on everywhere: Ratta's own switch.
  private const val EDGE_OFF = 19999
  private const val EDGE_ON = 18888
  // Black, dark grey, grey, light grey.
  private val SHADES = intArrayOf(0, -101, -102, 254)
  // Needle sizes against the width of line they draw in device pixels, as
  // supernote_draw matched them by eye.
  private val WIDTHS = floatArrayOf(2.5f, 5.5f, 11f)
  private val SIZES = intArrayOf(200, 900, 2400)

  private var binder: IBinder? = null
  private var looked = false
  // What the page asked for; kept while the app is in the background.
  private var wanted = false
  private var live = false
  private var widthPx = 4f
  private var shade = 0
  private var areas = IntArray(0)
  // The outcome of each call's last attempt, for the Pen check view.
  private val outcomes = linkedMapOf<String, String>()

  @Synchronized
  fun status(): JSONObject = JSONObject().apply {
    put("live", live)
    for ((k, v) in outcomes) put(k, v)
  }

  @Synchronized
  fun exists(): Boolean = service() != null

  @Synchronized
  fun set(context: Context, on: Boolean, width: Float, shadeIndex: Int) {
    wanted = on
    widthPx = width
    shade = shadeIndex.coerceIn(0, SHADES.size - 1)
    when {
      !on -> { stop(context); areas = IntArray(0) }
      // Claimed already: a new width or shade needs only the pen.
      live -> pen()
      else -> start(context)
    }
  }

  // Where the firmware must not ink, from areasFor. Empty inks everywhere.
  @Synchronized
  fun setAreas(rects: IntArray) {
    if (rects.size % 4 != 0 || rects.contentEquals(areas)) return
    areas = rects
    outcomes["areas"] = "${rects.size / 4} rects"
    if (live) disabled()
  }

  @Synchronized
  fun clear() {
    send(DRAW_BUFFER) { it.writeInt(255); it.writeInt(0) }
  }

  // The firmware keeps drawing for whichever window has focus, so the ink
  // goes off whenever the app loses focus, without waiting for the page.
  @Synchronized
  fun pause(context: Context) {
    if (!live) return
    // inkread found the clear works only while the ink is claimed.
    clear()
    stop(context)
  }

  @Synchronized
  fun resume(context: Context) {
    if (wanted) start(context)
  }

  private fun start(context: Context) {
    if (service() == null) return
    // Claiming again is harmless, and the firmware drops the claim when
    // another window takes focus.
    send(APP_INFO) { it.writeInt(0); it.writeInt(0) }
    fullUiAuto(context, true)
    pen()
    disabled()
    live = true
  }

  private fun pen() = send(PEN) { it.writeInt(NEEDLE); it.writeInt(size(widthPx)); it.writeInt(SHADES[shade]) }

  // The list replaces the last one. Each rect is left, top, width, height,
  // as supernote_draw and inkread write it.
  private fun disabled() {
    if (areas.isEmpty()) return area(EDGE_ON)
    send(DISABLED_AREAS) {
      it.writeInt(areas.size / 4)
      for (i in areas.indices step 4) {
        it.writeInt(areas[i]); it.writeInt(areas[i + 1]); it.writeInt(areas[i + 2]); it.writeInt(areas[i + 3]); it.writeInt(0)
      }
    }
  }

  // `flat` is the writing area's left, top, right, bottom, then the same for
  // each control inside it, all in screen pixels. Returns rects as left, top,
  // width, height: four bands around the area, then the controls. eink-unistroke
  // reports that some firmware reads the last two fields as right and bottom;
  // each band reaches past the area's far side, so read that way it only grows
  // over parts that are already disabled or off the screen.
  fun areasFor(flat: IntArray): IntArray {
    if (flat.size < 4 || flat.size % 4 != 0) return IntArray(0)
    val far = EDGE_OFF
    val (l, t, r, b) = flat.take(4).map { it.coerceIn(0, far) }
    val out = mutableListOf<Int>()
    if (t > 0) out += listOf(0, 0, far, t)
    out += listOf(0, b, far, far)
    if (l > 0) out += listOf(0, t, l, b)
    out += listOf(r, t, far, b)
    for (i in 4 until flat.size step 4) {
      val w = flat[i + 2] - flat[i]
      val h = flat[i + 3] - flat[i + 1]
      if (w > 0 && h > 0) out += listOf(flat[i], flat[i + 1], w, h)
    }
    return out.toIntArray()
  }

  private fun stop(context: Context) {
    if (!live) return
    area(EDGE_OFF)
    fullUiAuto(context, false)
    live = false
  }

  private fun area(edge: Int) = send(DISABLED_AREAS) {
    it.writeInt(1)
    it.writeInt(0); it.writeInt(0); it.writeInt(edge); it.writeInt(edge); it.writeInt(0)
  }

  private fun size(width: Float): Int {
    if (width <= WIDTHS[0]) return SIZES[0]
    for (i in 1 until WIDTHS.size) {
      if (width <= WIDTHS[i]) {
        val t = (width - WIDTHS[i - 1]) / (WIDTHS[i] - WIDTHS[i - 1])
        return (SIZES[i - 1] + t * (SIZES[i] - SIZES[i - 1])).toInt()
      }
    }
    return SIZES[SIZES.size - 1]
  }

  // ServiceManager.getService is hidden but on Android 11's unsupported list,
  // which every target SDK may call.
  private fun service(): IBinder? {
    binder?.let { if (it.isBinderAlive) return it }
    if (looked && binder == null) return null
    looked = true
    binder = try {
      val get = Class.forName("android.os.ServiceManager").getMethod("getService", String::class.java)
      NAMES.firstNotNullOfOrNull { name -> (get.invoke(null, name) as? IBinder)?.also { outcomes["service"] = name } }
    } catch (e: Throwable) {
      outcomes["service"] = e.toString()
      null
    }
    if (binder == null) outcomes.putIfAbsent("service", "missing")
    return binder
  }

  private inline fun send(code: Int, write: (Parcel) -> Unit) {
    val b = service() ?: return
    val data = Parcel.obtain()
    val reply = Parcel.obtain()
    try {
      data.writeInterfaceToken(TOKEN)
      data.writeString(CALLER)
      write(data)
      val ok = b.transact(code, data, reply, 0)
      outcomes["tx$code"] = if (ok) "ok, ${reply.dataSize()} byte reply" else "refused"
    } catch (e: Throwable) {
      // A dead or refusing service leaves the page's own live stroke.
      outcomes["tx$code"] = e.toString()
    } finally {
      data.recycle()
      reply.recycle()
    }
  }

  // The e-ink service's switch for drawing ink over this window. inkread
  // found it refused to apps outside the system; it is asked anyway, as
  // supernote_draw does.
  private fun fullUiAuto(context: Context, on: Boolean) {
    outcomes["enableFullUiAuto"] = try {
      val eink = context.getSystemService("eink")
      if (eink == null) "no eink service"
      else "$on: ${eink.javaClass.getMethod("enableFullUiAuto", Boolean::class.javaPrimitiveType).invoke(eink, on)}"
    } catch (e: Throwable) {
      "$on: ${(e.cause ?: e)}"
    }
  }
}
