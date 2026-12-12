package app.wayfinder.car.map

/**
 * Paces the map following the car. Each glide takes as long as the gap since the last one began
 * ([SceneLayout.glideMs]), so the map is still moving when the next fix comes. A move to where the
 * camera is already going isn't begun again: the scene is redrawn for other reasons too (the time
 * left, the lights ahead), and each fresh start of the same glide was a jolt.
 */
class FollowPace {
  private var last: Any? = null
  private var lastAtMs: Long? = null

  /** How long the glide to [to] (everything the camera is set to) takes; null when it's already going there. */
  fun glideMs(to: Any, nowMs: Long): Int? {
    if (to == last) return null
    val ms = SceneLayout.glideMs(lastAtMs?.let { nowMs - it })
    last = to
    lastAtMs = nowMs
    return ms
  }

  /** The camera was put somewhere else (another scene, or dragged): the next follow glide starts afresh. */
  fun reset() {
    last = null
    lastAtMs = null
  }
}
