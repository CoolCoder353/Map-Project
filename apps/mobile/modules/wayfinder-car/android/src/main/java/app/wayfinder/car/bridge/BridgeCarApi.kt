package app.wayfinder.car.bridge

import app.wayfinder.car.CarMessages
import org.json.JSONArray
import org.json.JSONObject

class BridgeCarApi(private val bridge: CarBridge) : CarApi {
  override fun status(done: (Result<CarStatus>) -> Unit) = ask("status", JSONObject(), Protocol::status, done)
  override fun search(query: String, done: (Result<List<CarPlace>>) -> Unit) = ask("search", JSONObject().put("q", query), Protocol::places, done)
  override fun lookup(at: LngLat, done: (Result<CarPlace?>) -> Unit) =
    ask("lookup", JSONObject().put("at", JSONArray().put(at.lon).put(at.lat)), Protocol::lookup, done)
  override fun discover(done: (Result<List<CarPlace>>) -> Unit) = ask("discover", JSONObject(), Protocol::places, done)
  override fun plan(to: CarPlace, done: (Result<PlanResult>) -> Unit) =
    ask("plan", JSONObject().put("to", JSONArray().put(to.location.lon).put(to.location.lat)), Protocol::plan, done)
  override fun planned(done: (Result<List<PlannedItem>>) -> Unit) = ask("planned", JSONObject(), Protocol::planned, done)
  override fun routeLine(routeId: String, done: (Result<List<LngLat>>) -> Unit) =
    ask("routeLine", JSONObject().put("routeId", routeId), { Protocol.line(it.getJSONArray("geometry")) }, done)
  override fun start(routeId: String, destinationName: String, done: (Result<Unit>) -> Unit) =
    ask("start", JSONObject().put("routeId", routeId).put("destinationName", destinationName), { }, done)
  override fun speedLimit(at: LngLat, headingDeg: Double?, done: (Result<CarSpeedLimit>) -> Unit) =
    ask("speedLimit", JSONObject().put("lon", at.lon).put("lat", at.lat).put("headingDeg", headingDeg ?: JSONObject.NULL), Protocol::speedLimit, done)
  override fun location(fix: CarFix) = bridge.call(
    "location",
    JSONObject().put("lon", fix.lon).put("lat", fix.lat)
      .put("accuracyM", fix.accuracyM ?: JSONObject.NULL).put("speedMps", fix.speedMps ?: JSONObject.NULL)
      .put("headingDeg", fix.headingDeg ?: JSONObject.NULL).put("timeMs", fix.timeMs),
  ) { }
  override fun stopsAlong(kind: String, done: (Result<List<CarPlace>>) -> Unit) = ask("stopsAlong", JSONObject().put("kind", kind), Protocol::places, done)
  override fun addStop(place: CarPlace, done: (Result<Unit>) -> Unit) =
    ask("addStop", JSONObject().put("name", place.name).put("location", JSONArray().put(place.location.lon).put(place.location.lat)), { }, done)
  override fun stop() = bridge.call("stop", JSONObject()) { }
  override fun setMuted(muted: Boolean) = bridge.call("mute", JSONObject().put("muted", muted)) { }
  override fun carSession(active: Boolean) = bridge.call("carSession", JSONObject().put("active", active)) { }
  override fun simulate(done: (Result<Unit>) -> Unit) = ask("simulate", JSONObject(), { }, done)
  override fun report(screenshotJpeg: String?, done: (Result<Unit>) -> Unit) =
    ask("report", JSONObject().apply { screenshotJpeg?.let { put("screenshotJpeg", it) } }, { }, done)
  override val navigation: CarNav? get() = readNav(bridge.navigation)
  override fun onNavigation(listener: (CarNav?) -> Unit): () -> Unit = bridge.onNavigation { json -> listener(readNav(json)) }

  /** The trip as last read, while one runs. */
  private var lastRead: CarNav? = null

  /**
   * The trip the phone sent, or null when there is none. An update that can't be read is not the
   * trip ending: the car keeps what it last read, rather than leaving the directions and saying
   * they stopped while the phone goes on navigating.
   */
  private fun readNav(json: JSONObject?): CarNav? {
    if (json == null) {
      lastRead = null
      return null
    }
    runCatching { Protocol.nav(json) }
      .onSuccess { lastRead = it }
      .onFailure { android.util.Log.w("WayfinderCar", "a trip update couldn't be read: ${it.message}") }
    return lastRead
  }

  /**
   * An answer that can't be read means the phone app and the car app are out of step (one was
   * updated, the other not); the driver gets told what to do rather than the parser's words.
   */
  private fun <T> ask(method: String, params: JSONObject, read: (JSONObject) -> T, done: (Result<T>) -> Unit) =
    bridge.call(method, params) { r ->
      done(r.mapCatching(read).recoverCatching { e -> throw if (e is CarBridgeError || e is CarBridgeTimeout) e else CarBridgeError(OUT_OF_STEP) })
    }

  private companion object {
    const val OUT_OF_STEP = CarMessages.UPDATE_PHONE_APP
  }
}
