package app.wayfinder.car.map

import android.app.Presentation
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Point as ScreenPoint
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.SystemClock
import android.view.View
import android.widget.FrameLayout
import androidx.car.app.CarContext
import androidx.car.app.SurfaceCallback
import androidx.car.app.SurfaceContainer
import app.wayfinder.car.bridge.LngLat
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdate
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory.*
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import kotlin.math.ln

/**
 * The map on the car screen: MapLibre (the phone map's engine) in a Presentation on a virtual
 * display that draws into the car's surface. Uses the server's own style, dark at night. While
 * driving, the car's position and the speed readout are views over the map (see CarOverlays.kt),
 * and the driver can zoom and drag it ([MapControls]).
 */
class CarMapRenderer(private val carContext: CarContext) : SurfaceCallback, MapScenes, MapControls, MapPictures {
  private var display: VirtualDisplay? = null
  private var presentation: Presentation? = null
  private var mapView: MapView? = null
  private var map: MapLibreMap? = null
  private var styles: Pair<String?, String?> = null to null
  private val styleLoads = StyleLoads()
  private var scene: MapScene = MapScene.Overview(null)
  private var surfaceSize = Rect()
  /** The car screen's density, for drawing the markers (MapPins) at their size there. */
  private var dpi = 160
  private var visible = Rect()
  private var puck: PuckView? = null
  private var speed: SpeedView? = null
  private var ahead: AheadView? = null
  private val follow = FollowCamera()
  private val pace = FollowPace()
  private val pannedListeners = LinkedHashSet<(Boolean) -> Unit>()

  override val panned: Boolean get() = follow.panned

  override fun onSurfaceAvailable(container: SurfaceContainer) {
    // A new surface replaces any earlier one; drop that map rather than leak it.
    release()
    val surface = container.surface ?: return
    MapLibre.getInstance(carContext)
    // No display means no map, but must not crash: the phone's navigation runs in this process.
    val vd = carContext.getSystemService(DisplayManager::class.java).createVirtualDisplay(
      "wayfinder-car-map", container.width, container.height, container.dpi, surface, DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY,
    ) ?: return
    val p = Presentation(carContext, vd.display)
    val view = MapView(p.context)
    view.onCreate(null)
    view.addOnDidFailLoadingMapListener { styleLoads.failed() }
    val puckView = PuckView(p.context, Color.parseColor(ACCENT)).apply { visibility = View.GONE }
    val speedView = SpeedView(p.context).apply { visibility = View.GONE }
    val aheadView = AheadView(p.context).apply { visibility = View.GONE }
    p.setContentView(
      FrameLayout(p.context).apply {
        addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        addView(puckView, FrameLayout.LayoutParams(puckView.sizePx, puckView.sizePx))
        addView(speedView, FrameLayout.LayoutParams(speedView.sizePx, speedView.heightPx))
        addView(aheadView, FrameLayout.LayoutParams(aheadView.widthPx, aheadView.heightPx))
      },
    )
    p.show()
    puck = puckView
    speed = speedView
    ahead = aheadView
    view.onStart()
    view.onResume()
    display = vd
    presentation = p
    mapView = view
    view.getMapAsync { m ->
      if (mapView !== view) return@getMapAsync // released before it was ready
      map = m
      m.uiSettings.isLogoEnabled = false // OSM attribution stays on
      styleLoads.reset()
      refreshStyle()
    }
    surfaceSize = Rect(0, 0, container.width, container.height)
    dpi = container.dpi
    LastPosition.load(carContext)
    if (visible.isEmpty) visible = Rect(surfaceSize)
  }

  override fun onVisibleAreaChanged(visibleArea: Rect) {
    visible = visibleArea
    applyCamera()
    applyOverlays()
  }

  /** The driver dragging the map (in pan mode, or on a touch screen). */
  override fun onScroll(distanceX: Float, distanceY: Float) {
    val m = map ?: return
    // A tap arrives as a tiny scroll: not enough to stop following the car (C62).
    if (scene is MapScene.Following && !follow.drag(distanceX, distanceY)) return
    if (scene is MapScene.Following && follow.pan()) {
      applyScene() // the car's marker goes onto the map, which no longer follows it
      pannedListeners.toList().forEach { it(true) }
    }
    m.scrollBy(-distanceX, -distanceY)
  }

  /** Pinching, or a double tap (which hosts send as a scale factor of 2 or less than 0). */
  override fun onScale(focusX: Float, focusY: Float, scaleFactor: Float) {
    val steps = if (scaleFactor <= 0f) 1.0 else ln(scaleFactor.toDouble()) / ln(2.0)
    if (scene is MapScene.Following && !follow.panned) zoomBy(steps)
    else map?.moveCamera(CameraUpdateFactory.zoomBy(steps, ScreenPoint(focusX.toInt(), focusY.toInt())))
  }

  override fun zoomBy(steps: Double) {
    val m = map ?: return
    if (scene is MapScene.Following && !follow.panned) {
      if (follow.zoomBy(steps)) applyCamera()
    } else {
      m.moveCamera(CameraUpdateFactory.zoomBy(steps))
    }
  }

  override fun recentre() {
    if (!follow.recentre()) return
    applyScene()
    pannedListeners.toList().forEach { it(false) }
  }

  /** The map with the car's marker and the speed readout on it, which are views over the map. */
  override fun capture(done: (String?) -> Unit) {
    val m = map ?: return done(null)
    val overlays = listOfNotNull<View>(puck, speed, ahead).filter { it.visibility == View.VISIBLE }
    m.snapshot { shot ->
      done(
        runCatching {
          val picture = shot.copy(Bitmap.Config.ARGB_8888, true)
          val canvas = Canvas(picture)
          overlays.forEach { v ->
            val saved = canvas.save()
            canvas.translate(v.x, v.y)
            v.draw(canvas)
            canvas.restoreToCount(saved)
          }
          MapPicture.encode(picture)
        }.getOrNull(),
      )
    }
  }

  override fun onPannedChanged(listener: (Boolean) -> Unit): () -> Unit {
    pannedListeners += listener
    return { pannedListeners -= listener }
  }

  override fun onStableAreaChanged(stableArea: Rect) {}

  override fun onSurfaceDestroyed(container: SurfaceContainer) = release()

  fun setStyles(light: String?, dark: String?) {
    styles = light to dark
    refreshStyle()
  }

  /** Also called when the car switches between day and night, and to retry a style that failed. */
  fun refreshStyle() {
    val m = map ?: return
    val url = styleLoads.next(if (carContext.isDarkMode) styles.second else styles.first) ?: return
    m.setStyle(Style.Builder().fromUri(url)) { style ->
      styleLoads.loaded()
      addLayers(style)
      applyScene()
    }
  }

  override fun show(scene: MapScene) {
    remember(scene)
    // Leaving the driving screen ends any panning: the next trip starts following again.
    if (scene !is MapScene.Following && follow.recentre()) pannedListeners.toList().forEach { it(false) }
    this.scene = scene
    refreshStyle() // loads the style if an earlier try failed; otherwise nothing to do
    applyScene()
  }

  private fun remember(scene: MapScene) {
    when (scene) {
      is MapScene.Overview -> LastPosition.remember(scene.here)
      is MapScene.Following -> LastPosition.remember(scene.position)
      else -> Unit
    }
  }

  fun release() {
    if (mapView != null) LastPosition.save(carContext)
    mapView?.run { onPause(); onStop(); onDestroy() }
    presentation?.dismiss()
    display?.release()
    mapView = null
    puck = null
    speed = null
    ahead = null
    presentation = null
    display = null
    map = null
    styleLoads.reset()
  }

  private fun addLayers(style: Style) {
    val c = CarColours.of(carContext.isDarkMode)
    // Street names bigger than on the phone: the car's screen is read at arm's length (C91).
    (style.getLayer(CarMapLayers.ROAD_LABEL) as? SymbolLayer)?.setProperties(
      textSize(Expression.interpolate(Expression.linear(), Expression.zoom(), Expression.stop(13, 10 * CarMapLayers.ROAD_LABEL_SCALE), Expression.stop(18, 14 * CarMapLayers.ROAD_LABEL_SCALE))),
    )
    style.addSource(GeoJsonSource(START))
    style.addSource(GeoJsonSource(OTHERS))
    style.addSource(GeoJsonSource(TRAVELLED))
    style.addSource(GeoJsonSource(SELECTED))
    style.addSource(GeoJsonSource(MARKERS))
    style.addSource(GeoJsonSource(POSITION))
    style.addSource(GeoJsonSource(LIGHTS))
    style.addLayer(LineLayer(OTHERS, OTHERS).withProperties(lineColor(c.others), lineWidth(6f), lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND)))
    style.addLayer(LineLayer(TRAVELLED, TRAVELLED).withProperties(lineColor(c.travelled), lineWidth(6f), lineOpacity(0.85f), lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND)))
    // A white edge keeps the chosen route clear of the roads and labels under it, day and night.
    style.addLayer(LineLayer(CASING, SELECTED).withProperties(lineColor(c.casing), lineWidth(12f), lineOpacity(0.9f), lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND)))
    style.addLayer(LineLayer(SELECTED, SELECTED).withProperties(lineColor(ACCENT), lineWidth(8f), lineCap(Property.LINE_CAP_ROUND), lineJoin(Property.LINE_JOIN_ROUND)))
    // Lights ahead on the route: red where the car will likely stop, green where not.
    style.addLayer(
      CircleLayer(LIGHTS, LIGHTS).withProperties(
        circleColor(Expression.switchCase(Expression.get(MapFeatures.RED), Expression.color(android.graphics.Color.parseColor(LIGHT_RED)), Expression.color(android.graphics.Color.parseColor(LIGHT_GREEN)))),
        circleRadius(7f), circleStrokeColor(WHITE), circleStrokeWidth(2.5f),
      ),
    )
    // Where the chosen route starts, before Go (C13, C34).
    style.addLayer(CircleLayer(START, START).withProperties(circleColor(WHITE), circleRadius(7f), circleStrokeColor(ACCENT), circleStrokeWidth(4f)))
    style.addLayer(CircleLayer(POSITION, POSITION).withProperties(circleColor(ACCENT), circleRadius(10f), circleStrokeColor(WHITE), circleStrokeWidth(3f)))
    // Numbered pins and the destination (MapPins), on top and never hidden for overlapping.
    // Pins always show, and the map's own labels make way for them rather than sit under them (C-U2).
    style.addLayer(SymbolLayer(MARKERS, MARKERS).withProperties(iconImage(Expression.get(MapFeatures.IMAGE)), iconAllowOverlap(true), iconIgnorePlacement(false)))
  }

  private fun applyScene() {
    // The camera and the car's marker don't wait on the style: while one loads, the map still
    // follows the car, with its marker over it.
    val style = map?.style?.takeIf { it.isFullyLoaded } ?: run {
      applyCamera()
      applyOverlays()
      return
    }
    val d = SceneLayout.drawing(scene)
    style.getSourceAs<GeoJsonSource>(SELECTED)?.setGeoJson(MapFeatures.lines(listOf(d.selected)))
    style.getSourceAs<GeoJsonSource>(OTHERS)?.setGeoJson(MapFeatures.lines(d.others))
    style.getSourceAs<GeoJsonSource>(TRAVELLED)?.setGeoJson(MapFeatures.lines(listOf(d.travelled)))
    // Drawn for the car screen's density, the first time a scene needs each one.
    MapPins.missing(d, style::getImage).forEach { style.addImage(it, MapPins.image(it, dpi)) }
    style.getSourceAs<GeoJsonSource>(MARKERS)?.setGeoJson(MapFeatures.markers(d))
    style.getSourceAs<GeoJsonSource>(LIGHTS)?.setGeoJson(MapFeatures.lights(d.lights))
    style.getSourceAs<GeoJsonSource>(START)?.setGeoJson(MapFeatures.points(listOfNotNull(d.start)))
    val clutter = if (CarMapLayers.hidden(scene)) Property.NONE else Property.VISIBLE
    CarMapLayers.CLUTTER.forEach { id -> style.getLayer(id)?.setProperties(visibility(clutter)) }
    // Following the car, its marker is the fixed view over the map (no jumping from fix to fix).
    val onMap = d.position?.takeUnless { followingCar() }
    style.getSourceAs<GeoJsonSource>(POSITION)?.setGeoJson(MapFeatures.points(listOfNotNull(onMap)))
    applyCamera()
    applyOverlays()
  }

  private fun followingCar() = !follow.panned && SceneLayout.camera(scene) is CameraSpec.Follow

  private fun applyOverlays() {
    val s = scene as? MapScene.Following
    puck?.let { p ->
      val on = s != null && map != null && followingCar()
      p.visibility = if (on) View.VISIBLE else View.GONE
      if (on && !visible.isEmpty) {
        val (x, y) = SceneLayout.followPoint(visible.left, visible.top, visible.right, visible.bottom, speedColumn())
        p.translationX = x - p.sizePx / 2f
        p.translationY = y - p.sizePx / 2f
        p.pointing = s!!.headingDeg != null
      }
    }
    speed?.let { v ->
      v.set(s?.speedLimitKmh, s?.speedKmh, s?.speedLimitEstimated == true)
      if (!visible.isEmpty) {
        val margin = 12 * v.resources.displayMetrics.density
        v.translationX = visible.left + margin
        v.translationY = visible.bottom - margin - v.heightPx
      }
    }
    // What's ahead to watch for, above the speed readout in the same column.
    ahead?.let { a ->
      a.set(s?.ahead?.label, s?.ahead?.distanceM)
      val v = speed
      if (!visible.isEmpty && v != null) {
        val d = a.resources.displayMetrics.density
        a.translationX = visible.left + 12 * d
        a.translationY = visible.bottom - 12 * d - v.heightPx - AheadView.GAP_DP * d - a.heightPx
      }
    }
    // The map's credit at the bottom of what can be seen, right of the speed readout, rather than
    // under the list card (C77).
    map?.uiSettings?.let { ui ->
      if (visible.isEmpty) return@let
      val margin = (8 * carContext.resources.displayMetrics.density).toInt()
      ui.attributionGravity = android.view.Gravity.BOTTOM or android.view.Gravity.START
      ui.setAttributionMargins(visible.left + speedColumn() + margin, 0, 0, surfaceSize.height() - visible.bottom + margin)
    }
  }

  /** The left of the visible area kept for the speed readout while it shows. */
  private fun speedColumn(): Int {
    val v = speed ?: return 0
    val following = scene is MapScene.Following && followingCar()
    return SceneLayout.speedColumn(v.sizePx, (12 * v.resources.displayMetrics.density).toInt(), following && v.visibility == View.VISIBLE)
  }

  private fun applyCamera() {
    val m = map ?: return
    if (visible.isEmpty) return
    val pad = SceneLayout.padding(surfaceSize.width(), surfaceSize.height(), visible.left, visible.top, visible.right, visible.bottom, speedColumn())
    val (left, top, right, bottom) = pad.toList()
    val spec = SceneLayout.camera(scene, LastPosition.at)
    // Every move but following the car jumps (SA-1).
    val move = { update: CameraUpdate ->
      pace.reset()
      val ms = SceneLayout.moveMs(spec)
      if (ms > 0) m.easeCamera(update, ms, false) else m.moveCamera(update)
    }
    when (spec) {
      // Moved away by the driver: left where they put it until Re-centre.
      is CameraSpec.Follow -> if (follow.panned) pace.reset() else {
        val padTop = top + visible.height() * SceneLayout.FOLLOW_TOP_SHARE
        val ms = pace.glideMs(listOf(spec.target, spec.bearing, follow.zoom, left, padTop, right, bottom), SystemClock.uptimeMillis()) ?: return
        // An even speed, not eased: eased, the map slowed to a stop at every fix.
        m.easeCamera(
          CameraUpdateFactory.newCameraPosition(
            CameraPosition.Builder()
              .target(spec.target.latLng())
              .zoom(follow.zoom)
              .tilt(SceneLayout.tilt(spec))
              .apply { spec.bearing?.let { bearing(it) } }
              // Keep the car low in the view so more of the road ahead shows (see SceneLayout.followPoint).
              .padding(left, padTop, right, bottom)
              .build(),
          ),
          ms,
          false,
        )
      }
      is CameraSpec.Fit -> {
        val distinct = spec.points.distinct()
        if (distinct.size == 1) {
          move(flat(distinct[0], 15.0, pad))
        } else {
          // Flat and north up, whatever the drive before left the camera at (C27).
          val bounds = LatLngBounds.Builder().includes(distinct.map { it.latLng() }).build()
          move(CameraUpdateFactory.newLatLngBounds(bounds, 0.0, 0.0, (left + 40).toInt(), (top + 40).toInt(), (right + 40).toInt(), (bottom + 40).toInt()))
        }
      }
      is CameraSpec.Center -> move(flat(spec.target, spec.zoom, pad))
      CameraSpec.Keep -> Unit
    }
  }

  private fun LngLat.latLng() = LatLng(lat, lon)

  /** Looking straight down, north up: every map but the one following the car (C5, C24, C27). */
  private fun flat(at: LngLat, zoom: Double, pad: DoubleArray) =
    CameraUpdateFactory.newCameraPosition(CameraPosition.Builder().target(at.latLng()).zoom(zoom).tilt(0.0).bearing(0.0).padding(pad[0], pad[1], pad[2], pad[3]).build())

  private companion object {
    const val SELECTED = "wf-route-selected"
    const val OTHERS = "wf-route-others"
    const val MARKERS = "wf-markers"
    const val CASING = "wf-route-casing"
    const val POSITION = "wf-position"
    const val TRAVELLED = "wf-travelled"
    const val LIGHTS = "wf-lights"
    const val START = "wf-start"
    // As the phone draws them (MapCanvas LIGHT_COLOURS).
    const val LIGHT_RED = "#d93025"
    const val LIGHT_GREEN = "#188038"
    // The phone's accent (src/lib/theme.ts); the rest by day or night (CarColours).
    const val ACCENT = CarColours.ACCENT
    const val WHITE = "#ffffff"
  }
}
