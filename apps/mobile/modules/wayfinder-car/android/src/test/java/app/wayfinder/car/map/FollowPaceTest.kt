package app.wayfinder.car.map

import app.wayfinder.car.bridge.LngLat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FollowPaceTest {
  private fun at(lon: Double) = listOf(LngLat(lon, -27.4), 90.0, 16.0)

  /** Eased glides shorter than the gap between fixes stopped and set off again once a second. */
  @Test fun eachGlideTakesAsLongAsTheFixesAreApart() {
    val pace = FollowPace()
    assertEquals(SceneLayout.FOLLOW_MS, pace.glideMs(at(153.0), 10_000))
    assertEquals(1_200, pace.glideMs(at(153.001), 11_200))
    assertEquals(800, pace.glideMs(at(153.002), 12_000))
  }

  /** Redrawn for the time left or the lights, with the car where it was: the glide isn't begun again. */
  @Test fun theSameMoveAgainIsNotBegunAgain() {
    val pace = FollowPace()
    pace.glideMs(at(153.0), 10_000)
    assertNull(pace.glideMs(at(153.0), 10_300))
    // The gap counts from when the glide began, not from the redraw.
    assertEquals(1_000, pace.glideMs(at(153.001), 11_000))
  }

  @Test fun afterTheCameraWasPutElsewhereTheNextGlideStartsAfresh() {
    val pace = FollowPace()
    pace.glideMs(at(153.0), 10_000)
    pace.reset()
    assertEquals(SceneLayout.FOLLOW_MS, pace.glideMs(at(153.0), 10_100))
  }
}
