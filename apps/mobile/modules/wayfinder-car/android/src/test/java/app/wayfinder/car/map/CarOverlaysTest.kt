package app.wayfinder.car.map

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The speed readout and position marker over the car map: plain views, so tested without the map. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CarOverlaysTest {
  private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
  private fun View.drawn() = draw(Canvas(Bitmap.createBitmap(200, 200, Bitmap.Config.ARGB_8888)))

  @Test fun theSpeedReadoutShowsOnlyWithSomethingToSay() {
    val v = SpeedView(context).apply { visibility = View.GONE } // as the renderer makes it
    v.set(null, null)
    assertEquals(View.GONE, v.visibility)
    v.set(60, null)
    assertEquals("a limit alone", View.VISIBLE, v.visibility)
    v.drawn()
    v.set(null, 57)
    assertEquals("a speed alone (off the route)", View.VISIBLE, v.visibility)
    v.drawn()
    v.set(110, 118)
    v.drawn() // a three-figure limit, and over it
    v.set(null, null)
    assertEquals(View.GONE, v.visibility)
    assertTrue("the sign and the speed under it", v.heightPx > v.sizePx)
  }

  @Test fun whatIsAheadShowsOnlyOnceWarnedOf() {
    val v = AheadView(context).apply { visibility = View.GONE } // as the renderer makes it
    v.set(null, null)
    assertEquals(View.GONE, v.visibility)
    v.set("Level crossing", 183.0)
    assertEquals(View.VISIBLE, v.visibility)
    assertEquals("Level crossing, 180 m", v.shown)
    assertEquals("for the car's screen reader", "Level crossing, 180 m", v.contentDescription)
    v.drawn()
    v.set("Limit drops to 60", 1240.0)
    assertEquals("Limit drops to 60, 1.2 km", v.shown)
    v.drawn()
    v.set(null, null)
    assertEquals(View.GONE, v.visibility)
    assertEquals(null, v.shown)
  }

  @Test fun whatIsAheadIsWrappedByWholeWords() {
    val fits = { line: String -> line.length <= 9 }
    assertEquals(listOf("Level", "crossing"), AheadView.wrap("Level crossing", 3, fits))
    assertEquals(listOf("One-lane", "bridge"), AheadView.wrap("One-lane bridge", 3, fits))
    assertEquals(listOf("Ford"), AheadView.wrap(" Ford ", 3, fits))
    assertEquals(listOf("Curve,", "advised", "45"), AheadView.wrap("Curve, advised 45", 3, fits))
    assertEquals(listOf("Limit", "drops to", "60"), AheadView.wrap("Limit drops to 60", 3, fits))
    assertEquals(listOf("Mobile", "camera", "site"), AheadView.wrap("Mobile camera site", 3, fits))
    // Too long for the plate: the last line says there was more.
    assertEquals(listOf("a b c d", "e f g h", "i j k l…"), AheadView.wrap("a b c d e f g h i j k l m n o", 3, { it.length <= 7 }))
  }

  @Test fun thePositionMarkerPointsOnceTheWayIsKnown() {
    val p = PuckView(context, 0xFF1765CC.toInt())
    p.drawn()
    p.pointing = true
    assertTrue(p.pointing)
    p.drawn()
    p.pointing = true
    assertTrue(p.sizePx > 0)
  }
}
