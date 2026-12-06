package app.wayfinder.car.bridge

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

/** [lon, lat], as everywhere in Wayfinder; turned into LatLng only at the map. */
data class LngLat(val lon: Double, val lat: Double)

enum class Account { SIGNED_IN, SIGNED_OUT, OFFLINE }
/** [saved]: the driver's saved places, Home first then the nearest (none from an older phone app). */
/** [plannedRoutes]: how many routes are planned for driving, so Home offers them only when there are some (null from an older phone app: always offered). */
data class CarStatus(val account: Account, val styleLight: String?, val styleDark: String?, val searchHint: String, val here: LngLat?, val saved: List<CarPlace> = emptyList(), val plannedRoutes: Int? = null)
/** The limit where the car is, with no trip: [kmh] null where none is known; [estimated] the road's legal default, not a sign. */
data class CarSpeedLimit(val kmh: Int?, val estimated: Boolean, val road: String?)
/** [saved]: one of your saved places; [home]: the one saved as Home, however it was written. */
/** [address]: where it is, to name it beside a saved name like "Home". */
data class CarPlace(val id: String, val name: String, val detail: String, val location: LngLat, val distanceM: Double?, val saved: Boolean = false, val home: Boolean = false, val address: String? = null)
data class RouteOption(
  val routeId: String, val title: String, val detail: String,
  val durationS: Double, val distanceM: Double, val extraDurationS: Double, val geometry: List<LngLat>,
)
data class PlanResult(val options: List<RouteOption>, val note: String?)
data class PlannedItem(val id: String, val name: String, val option: RouteOption)
/** [exitAngleDeg]: roundabouts, how far round the exit is in the direction of travel (90 left, 180 straight on, 270 right). */
data class CarManeuver(val type: String, val exit: Int?, val exitAngleDeg: Int? = null)
data class NextStep(val maneuver: CarManeuver, val cue: String)
/** One position from the car's GNSS; what the phone's navigation follows when its own location is silent. */
data class CarFix(val lon: Double, val lat: Double, val accuracyM: Double?, val speedMps: Double?, val headingDeg: Double?, val timeMs: Long) {
  companion object {
    fun from(l: android.location.Location) = CarFix(
      l.longitude, l.latitude,
      l.accuracy.toDouble().takeIf { l.hasAccuracy() },
      l.speed.toDouble().takeIf { l.hasSpeed() },
      l.bearing.toDouble().takeIf { l.hasBearing() },
      l.time,
    )
  }
}
/** The step after the next one and how far it is from here, for the car's cluster. */
data class FollowingStep(val maneuver: CarManeuver, val cue: String, val road: String, val distanceM: Double)
/** A set of lights ahead: [red] where the car will likely have to stop there, else green. */
data class RouteLight(val at: LngLat, val red: Boolean)
/** The nearest thing ahead the driver has been warned of ("Level crossing", "Limit drops to 60") and how far it is. */
data class AheadWarning(val label: String, val distanceM: Double)
enum class NavStatus { STARTING, NAVIGATING, OFF_ROUTE, ARRIVED }
data class CarNav(
  val routeId: String, val destinationName: String?, val status: NavStatus,
  val rerouting: Boolean, val muted: Boolean, val error: String?,
  val maneuver: CarManeuver?, val cue: String, val road: String, val distanceToManeuverM: Double?, val next: NextStep?, val following: FollowingStep?,
  val remainingDistanceM: Double, val remainingDurationS: Double, val arrivalEpochMs: Long,
  val position: LngLat?, val headingDeg: Double?,
  /** Only while on the route; [speedKmh] is how fast the phone says the car is going. */
  val speedLimitKmh: Int? = null, val speedKmh: Int? = null,
  /** [speedLimitKmh] is the legal default for the road, not a mapped sign (absent from older phones: false). */
  val speedLimitEstimated: Boolean = false,
  /** Lights ahead with a known timing (absent from older phones: none). */
  val lights: List<RouteLight> = emptyList(),
  /** What's ahead to watch for (absent from older phones: nothing). */
  val ahead: AheadWarning? = null,
)

/**
 * Reads what the JavaScript side sends. apps/mobile/src/car/protocol.ts is the other half; the
 * fixtures under src/test/resources keep the two in step.
 */
object Protocol {
  fun status(o: JSONObject): CarStatus {
    val style = if (o.isNull("styleUrl")) null else o.getJSONObject("styleUrl")
    return CarStatus(
      account = when (o.getString("account")) {
        "signedIn" -> Account.SIGNED_IN
        "offline" -> Account.OFFLINE
        else -> Account.SIGNED_OUT
      },
      styleLight = style?.getString("light"),
      styleDark = style?.getString("dark"),
      searchHint = o.getString("searchHint"),
      here = if (o.isNull("here")) null else lngLat(o.getJSONArray("here")),
      saved = o.optJSONArray("saved")?.objects()?.map(::place).orEmpty(),
      plannedRoutes = if (o.has("plannedRoutes") && !o.isNull("plannedRoutes")) o.getInt("plannedRoutes") else null,
    )
  }

  fun speedLimit(o: JSONObject) = CarSpeedLimit(
    kmh = if (o.isNull("kmh")) null else o.getDouble("kmh").roundToInt(),
    estimated = o.getBoolean("estimated"),
    road = if (o.isNull("road")) null else o.getString("road"),
  )

  fun places(o: JSONObject): List<CarPlace> = o.getJSONArray("places").objects().map(::place)

  fun place(o: JSONObject) = CarPlace(
    o.getString("id"), o.getString("name"), o.getString("detail"), lngLat(o.getJSONArray("location")), o.doubleOrNull("distanceM"),
    saved = o.optBoolean("saved", false), home = o.optBoolean("home", false),
    address = if (o.has("address")) o.stringOrNull("address")?.takeIf { it.isNotBlank() } else null,
  )

  fun lookup(o: JSONObject): CarPlace? = if (o.isNull("place")) null else place(o.getJSONObject("place"))

  fun plan(o: JSONObject) = PlanResult(o.getJSONArray("options").objects().map(::option), o.stringOrNull("note"))

  fun planned(o: JSONObject): List<PlannedItem> =
    o.getJSONArray("items").objects().map { PlannedItem(it.getString("id"), it.getString("name"), option(it.getJSONObject("option"))) }

  fun option(o: JSONObject) = RouteOption(
    o.getString("routeId"), o.getString("title"), o.getString("detail"),
    o.getDouble("durationS"), o.getDouble("distanceM"), o.getDouble("extraDurationS"), line(o.getJSONArray("geometry")),
  )

  fun line(a: JSONArray): List<LngLat> = (0 until a.length()).map { lngLat(a.getJSONArray(it)) }

  fun nav(o: JSONObject) = CarNav(
    routeId = o.getString("routeId"),
    destinationName = o.stringOrNull("destinationName"),
    status = when (o.getString("status")) {
      "navigating" -> NavStatus.NAVIGATING
      "offRoute" -> NavStatus.OFF_ROUTE
      "arrived" -> NavStatus.ARRIVED
      else -> NavStatus.STARTING
    },
    rerouting = o.getBoolean("rerouting"),
    muted = o.getBoolean("muted"),
    error = o.stringOrNull("error"),
    maneuver = if (o.isNull("maneuver")) null else maneuver(o.getJSONObject("maneuver")),
    cue = o.getString("cue"),
    road = o.getString("road"),
    distanceToManeuverM = o.doubleOrNull("distanceToManeuverM"),
    next = if (o.isNull("next")) null else o.getJSONObject("next").let { NextStep(maneuver(it.getJSONObject("maneuver")), it.getString("cue")) },
    following = if (o.isNull("following")) null else o.getJSONObject("following").let {
      FollowingStep(maneuver(it.getJSONObject("maneuver")), it.getString("cue"), it.getString("road"), it.getDouble("distanceM"))
    },
    remainingDistanceM = o.getDouble("remainingDistanceM"),
    remainingDurationS = o.getDouble("remainingDurationS"),
    arrivalEpochMs = o.getLong("arrivalEpochMs"),
    position = if (o.isNull("position")) null else lngLat(o.getJSONArray("position")),
    headingDeg = o.doubleOrNull("headingDeg"),
    speedLimitKmh = o.doubleOrNull("speedLimitKmh")?.let(Math::round)?.toInt(),
    speedKmh = o.doubleOrNull("speedKmh")?.let(Math::round)?.toInt(),
    speedLimitEstimated = o.optBoolean("speedLimitEstimated", false),
    lights = o.optJSONArray("lights")?.objects()?.map { RouteLight(lngLat(it.getJSONArray("at")), it.getBoolean("red")) }.orEmpty(),
    ahead = o.optJSONObject("ahead")?.let { AheadWarning(it.getString("label"), it.getDouble("distanceM")) },
  )

  private fun maneuver(o: JSONObject) =
    CarManeuver(o.getString("type"), if (o.isNull("exit")) null else o.getInt("exit"), o.doubleOrNull("exitAngleDeg")?.let(Math::round)?.toInt())
  private fun lngLat(a: JSONArray) = LngLat(a.getDouble(0), a.getDouble(1))
  private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
  private fun JSONObject.doubleOrNull(k: String): Double? = if (isNull(k)) null else getDouble(k)
  private fun JSONObject.stringOrNull(k: String): String? = if (isNull(k)) null else getString(k)
}
