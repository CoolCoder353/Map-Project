package app.wayfinder.car.map

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.view.View
import app.wayfinder.car.nav.distanceText

/** What the speed readout in the car says; drawing is [SpeedView]'s. */
object SpeedReadout {
  /** Over the limit by enough that it isn't GPS wobble. */
  const val OVER_BY_KMH = 3

  fun shown(limitKmh: Int?, speedKmh: Int?) = limitKmh != null || speedKmh != null

  fun over(limitKmh: Int?, speedKmh: Int?) = limitKmh != null && speedKmh != null && speedKmh >= limitKmh + OVER_BY_KMH

  /** The speed box: dark, or all red while over the limit, so it shows at a glance (C69). */
  fun boxColour(limitKmh: Int?, speedKmh: Int?): Int = if (over(limitKmh, speedKmh)) OVER_RED else 0xE6202124.toInt()

  const val OVER_RED = 0xFFC5221F.toInt()
}

/**
 * The speed limit as Australian signs show it (black on white in a red ring, as on the phone's
 * Navigate screen) with the car's speed under it, red when over the limit. Drawn over the car map.
 * A limit that is only the legal default for the road, with no sign mapped, has a grey ring.
 */
class SpeedView(context: Context) : View(context) {
  private val density = context.resources.displayMetrics.density
  private var limitKmh: Int? = null
  private var speedKmh: Int? = null
  private var estimated = false
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER; typeface = Typeface.DEFAULT_BOLD }

  val sizePx: Int get() = (SIGN_DP * density).toInt()
  val heightPx: Int get() = ((SIGN_DP + GAP_DP + SPEED_DP) * density).toInt()

  fun set(limitKmh: Int?, speedKmh: Int?, estimated: Boolean = false) {
    if (limitKmh == this.limitKmh && speedKmh == this.speedKmh && estimated == this.estimated) return
    this.limitKmh = limitKmh
    this.speedKmh = speedKmh
    this.estimated = estimated
    visibility = if (SpeedReadout.shown(limitKmh, speedKmh)) VISIBLE else GONE
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val d = density
    val size = SIGN_DP * d
    limitKmh?.let { limit ->
      val r = size / 2
      fill.color = Color.WHITE
      canvas.drawCircle(r, r, r, fill)
      fill.style = Paint.Style.STROKE
      fill.strokeWidth = 6 * d
      fill.color = if (estimated) ESTIMATE_GREY else SIGN_RED
      canvas.drawCircle(r, r, r - 3 * d, fill)
      fill.style = Paint.Style.FILL
      text.color = Color.BLACK
      text.textSize = (if (limit >= 100) 19 else 22) * d
      canvas.drawText(limit.toString(), r, r - (text.descent() + text.ascent()) / 2, text)
    }
    speedKmh?.let { speed ->
      val top = (SIGN_DP + GAP_DP) * d
      fill.color = SpeedReadout.boxColour(limitKmh, speed)
      canvas.drawRoundRect(RectF(0f, top, size, top + SPEED_DP * d), 8 * d, 8 * d, fill)
      text.color = Color.WHITE
      text.textSize = 18 * d
      canvas.drawText(speed.toString(), size / 2, top + 19 * d, text)
      text.textSize = 10 * d
      text.color = Color.WHITE
      canvas.drawText("km/h", size / 2, top + 32 * d, text)
    }
  }

  private companion object {
    const val SIGN_DP = 60f
    const val GAP_DP = 6f
    const val SPEED_DP = 38f
    val SIGN_RED = Color.parseColor("#d0021b")
    val ESTIMATE_GREY = Color.parseColor("#8a8f98")
  }
}

/**
 * What's ahead to watch for, as Australian warning signs show it (black on yellow, as on the phone's
 * Navigate screen): its name, wrapped to fit, and how far. Drawn over the car map, above the speed
 * readout and as wide as it.
 */
class AheadView(context: Context) : View(context) {
  private val density = context.resources.displayMetrics.density
  private var lines: List<String> = emptyList()
  private var distance = ""
  private var label: String? = null
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER; typeface = Typeface.DEFAULT_BOLD }

  val widthPx: Int get() = (WIDTH_DP * density).toInt()
  val heightPx: Int get() = (HEIGHT_DP * density).toInt()

  /** What is shown, for tests and reports: "Level crossing, 180 m", or null when nothing is. */
  val shown: String? get() = label?.let { "$it, $distance" }

  fun set(label: String?, distanceM: Double?) {
    val distance = distanceM?.let(::distanceText) ?: ""
    if (label == this.label && distance == this.distance) return
    this.label = label
    this.distance = distance
    text.textSize = LABEL_DP * density
    lines = label?.let { wrap(it, MAX_LINES) { line -> text.measureText(line) <= (WIDTH_DP - 2 * PAD_DP) * density } }.orEmpty()
    visibility = if (label != null && distanceM != null) VISIBLE else GONE
    contentDescription = shown
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    if (label == null) return
    val d = density
    val box = RectF(0f, 0f, WIDTH_DP * d, HEIGHT_DP * d)
    fill.style = Paint.Style.FILL
    fill.color = SIGN_YELLOW
    canvas.drawRoundRect(box, 8 * d, 8 * d, fill)
    fill.style = Paint.Style.STROKE
    fill.strokeWidth = 3 * d
    fill.color = Color.BLACK
    canvas.drawRoundRect(RectF(1.5f * d, 1.5f * d, box.right - 1.5f * d, box.bottom - 1.5f * d), 7 * d, 7 * d, fill)
    fill.style = Paint.Style.FILL
    text.color = Color.BLACK
    text.textSize = LABEL_DP * d
    val lineHeight = (LABEL_DP + 2) * d
    var y = PAD_DP * d + LABEL_DP * d
    for (line in lines) {
      canvas.drawText(line, box.centerX(), y, text)
      y += lineHeight
    }
    text.textSize = DISTANCE_DP * d
    canvas.drawText(distance, box.centerX(), box.bottom - PAD_DP * d, text)
  }

  companion object {
    const val WIDTH_DP = 60f
    const val HEIGHT_DP = 66f
    const val GAP_DP = 6f
    private const val PAD_DP = 5f
    private const val LABEL_DP = 10f
    private const val DISTANCE_DP = 13f
    private const val MAX_LINES = 3
    val SIGN_YELLOW = Color.parseColor("#ffd200")

    /**
     * [label] in lines of whole words that each [fits], at most [maxLines]; a word too long for a
     * line has a line of its own, and what doesn't fit in the last line ends it with "…".
     */
    fun wrap(label: String, maxLines: Int, fits: (String) -> Boolean): List<String> {
      val lines = ArrayList<String>()
      for (word in label.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }) {
        val last = lines.lastOrNull()
        if (last != null && fits("$last $word")) lines[lines.size - 1] = "$last $word" else lines += word
      }
      if (lines.size <= maxLines) return lines
      return lines.take(maxLines - 1) + (lines[maxLines - 1] + "…")
    }
  }
}

/**
 * The car's position while the map follows it: fixed on the screen where the camera keeps the car
 * ([SceneLayout.followPoint]), so it stays still while the map glides under it. Points up, the way
 * the map is turned (the direction of travel), once that is known.
 */
class PuckView(context: Context, private val accent: Int) : View(context) {
  private val density = context.resources.displayMetrics.density
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val arrow = Path()
  var pointing = false
    set(value) {
      if (field != value) invalidate()
      field = value
    }

  val sizePx: Int get() = (SIZE_DP * density).toInt()

  override fun onDraw(canvas: Canvas) {
    val r = SIZE_DP * density / 2
    paint.color = Color.WHITE
    canvas.drawCircle(r, r, r, paint)
    paint.color = accent
    canvas.drawCircle(r, r, r - 3 * density, paint)
    if (!pointing) return
    val s = r * 0.55f
    arrow.reset()
    arrow.moveTo(r, r - s)
    arrow.lineTo(r + s * 0.75f, r + s * 0.8f)
    arrow.lineTo(r, r + s * 0.4f)
    arrow.lineTo(r - s * 0.75f, r + s * 0.8f)
    arrow.close()
    paint.color = Color.WHITE
    canvas.drawPath(arrow, paint)
  }

  private companion object {
    const val SIZE_DP = 26f
  }
}
