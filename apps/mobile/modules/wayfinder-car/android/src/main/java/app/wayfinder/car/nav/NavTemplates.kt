package app.wayfinder.car.nav

import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.CarColor
import androidx.car.app.model.CarIcon
import androidx.car.app.model.DateTimeWithZone
import androidx.car.app.navigation.model.Destination
import androidx.car.app.navigation.model.Maneuver
import androidx.car.app.navigation.model.MessageInfo
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.navigation.model.RoutingInfo
import androidx.car.app.navigation.model.Step
import androidx.car.app.navigation.model.TravelEstimate
import androidx.car.app.navigation.model.Trip
import app.wayfinder.car.bridge.CarManeuver
import app.wayfinder.car.bridge.CarNav
import app.wayfinder.car.bridge.NavStatus
import java.util.TimeZone

/**
 * The buttons on the car map while driving (car API level 2 and up): pan, zoom, and once the
 * driver has moved the map, back to following the car.
 */
class MapButtons(
  val panned: Boolean,
  val zoomIn: CarIcon,
  val zoomOut: CarIcon,
  val recentre: CarIcon,
  val onZoom: (steps: Double) -> Unit,
  val onRecentre: () -> Unit,
)

object NavTemplates {
  /** What the driving screen says before the phone has its first position for the trip. */
  const val FINDING_YOU = "Finding where you are…"

  /** End, tapped once: a second tap ends the trip, so a slip at speed doesn't. */
  const val END_CONFIRM = "Tap to end"
  /** The action that opens Add a stop. */
  const val ADD_STOP = "Add stop"

  /**
   * The turn card's colour: the app's blue, the route line's, so the card and the line ahead read as
   * one; darker at night. White text on either is well over 4.5:1, and a host that disagrees uses
   * its own.
   */
  val TURN_CARD: CarColor = CarColor.createCustom(0xFF1765CC.toInt(), 0xFF174EA6.toInt())

  fun navigation(
    nav: CarNav?,
    icons: ManeuverIcons,
    onEnd: () -> Unit,
    onMute: () -> Unit,
    onReport: (() -> Unit)? = null,
    /** "Add stop": somewhere to stop on the way, while there's a way still to go. */
    onAddStop: (() -> Unit)? = null,
    map: MapButtons? = null,
    /** End was tapped once: the next tap ends the trip. */
    confirmingEnd: Boolean = false,
    /** Muted as the driver last asked, before the phone has said so. */
    muted: Boolean = nav?.muted == true,
  ): NavigationTemplate {
    val arrived = nav?.status == NavStatus.ARRIVED
    // Report first and End last, with mute between: a slip from one doesn't do the other. Add stop
    // only opens a list, so a slip onto it costs a Back.
    val strip = ActionStrip.Builder()
      .apply { if (onReport != null && nav != null) addAction(Action.Builder().setTitle("Report").setOnClickListener(onReport).build()) }
      .apply { if (onAddStop != null && nav != null && !arrived) addAction(Action.Builder().setTitle(ADD_STOP).setOnClickListener(onAddStop).build()) }
      .addAction(Action.Builder().setIcon(icons.sound(muted)).setOnClickListener(onMute).build())
      .addAction(Action.Builder().setTitle(if (arrived) "Done" else if (confirmingEnd) END_CONFIRM else "End").setOnClickListener(onEnd).build())
      .build()
    val b = NavigationTemplate.Builder().setActionStrip(strip).setBackgroundColor(TURN_CARD)
    if (map != null) {
      b.setMapActionStrip(
        ActionStrip.Builder()
          .addAction(Action.PAN)
          .apply { if (map.panned) addAction(Action.Builder().setIcon(map.recentre).setOnClickListener(map.onRecentre).build()) }
          .addAction(Action.Builder().setIcon(map.zoomIn).setOnClickListener { map.onZoom(1.0) }.build())
          .addAction(Action.Builder().setIcon(map.zoomOut).setOnClickListener { map.onZoom(-1.0) }.build())
          .build(),
      )
      // Lets the host send drags (onScroll) to the map; nothing else to do on entering pan mode.
      b.setPanModeListener { }
    }
    when {
      nav == null -> b.setNavigationInfo(RoutingInfo.Builder().setLoading(true).build())
      arrived -> b.setNavigationInfo(
        MessageInfo.Builder("You’ve arrived").setImage(icons.iconFor("destination")).apply { nav.destinationName?.let { setText(it) } }.build(),
      )
      nav.rerouting -> b.setNavigationInfo(MessageInfo.Builder("Finding a new route…").build())
      nav.error != null -> b.setNavigationInfo(MessageInfo.Builder(nav.error).build())
      nav.status == NavStatus.OFF_ROUTE ->
        b.setNavigationInfo(MessageInfo.Builder("Off route").setText(nav.destinationName?.let { "A new way to $it is on its way" } ?: "A new route is on its way").build())
      // Not a spinner: one that never stops reads as the car app hanging.
      nav.status == NavStatus.STARTING && nav.maneuver == null ->
        b.setNavigationInfo(MessageInfo.Builder(FINDING_YOU).apply { nav.destinationName?.let { setText("To $it") } }.build())
      nav.maneuver == null -> b.setNavigationInfo(RoutingInfo.Builder().setLoading(true).build())
      else -> b.setNavigationInfo(routingInfo(nav, nav.maneuver, icons))
    }
    if (nav != null && !arrived) b.setDestinationTravelEstimate(estimate(nav))
    return b.build()
  }

  /** For the car's own displays (the cluster behind the wheel, heads-up). */
  fun trip(nav: CarNav, icons: ManeuverIcons): Trip = Trip.Builder()
    .addDestination(Destination.Builder().setName(nav.destinationName ?: "Destination").build(), estimate(nav))
    .apply {
      if (nav.road.isNotEmpty()) setCurrentRoad(nav.road)
      val m = nav.maneuver
      if (m != null && nav.status == NavStatus.NAVIGATING) {
        addStep(step(m, nav.cue, nav.road, icons), estimate(nav, nav.distanceToManeuverM ?: 0.0))
        // The cluster shows the step after this one, so it is always sent (not only when close, like the "then" hint).
        nav.following?.let { addStep(step(it.maneuver, it.cue, it.road, icons), estimate(nav, it.distanceM)) }
      } else setLoading(nav.status == NavStatus.STARTING)
    }
    .build()

  private fun routingInfo(nav: CarNav, m: CarManeuver, icons: ManeuverIcons): RoutingInfo =
    RoutingInfo.Builder()
      .setCurrentStep(step(m, nav.cue, nav.road, icons), distanceOf(nav.distanceToManeuverM ?: 0.0))
      .apply { nav.next?.let { setNextStep(step(it.maneuver, shortCue(it.cue), "", icons)) } }
      .build()

  private fun step(m: CarManeuver, cue: String, road: String, icons: ManeuverIcons): Step =
    Step.Builder(cue.ifEmpty { "Continue" })
      .setManeuver(
        Maneuver.Builder(Maneuvers.typeOf(m))
          .apply {
            when (Maneuvers.typeOf(m)) {
              Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CW -> setRoundaboutExitNumber(m.exit!!)
              Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CW_WITH_ANGLE -> setRoundaboutExitNumber(m.exit!!).setRoundaboutExitAngle(m.exitAngleDeg!!)
            }
          }
          .setIcon(icons.iconFor(m))
          .build(),
      )
      .apply { if (road.isNotEmpty()) setRoad(road) }
      .build()

  /** Arrival time and time left are for the whole trip; [meters] is how far the estimate's subject is (default: the destination). */
  private fun estimate(nav: CarNav, meters: Double = nav.remainingDistanceM): TravelEstimate =
    TravelEstimate.Builder(distanceOf(meters), DateTimeWithZone.create(nav.arrivalEpochMs, TimeZone.getDefault()))
      .setRemainingTimeSeconds(shownSeconds(nav.remainingDurationS))
      .build()

  /**
   * Time left, in whole minutes as the phone rounds them: the car shows whole minutes it cuts down,
   * so 75.6 minutes read "1 hr 15 min" on the car and "1 h 16 min" on the phone (C16).
   */
  fun shownSeconds(seconds: Double): Long = Math.round(seconds / 60.0) * 60

  private val SHORT_ROADS = listOf(
    "Street" to "St", "Road" to "Rd", "Drive" to "Dr", "Avenue" to "Ave", "Parade" to "Pde", "Terrace" to "Tce",
    "Highway" to "Hwy", "Crescent" to "Cres", "Court" to "Ct", "Place" to "Pl", "Boulevard" to "Blvd",
    "Circuit" to "Cct", "Esplanade" to "Esp", "Motorway" to "Mwy", "Freeway" to "Fwy", "Lane" to "La",
  ).map { (long, short) -> Regex("\\b$long\\b") to short }

  /**
   * The "then" line is one short line on the car's turn card: "Turn left onto Little Cribb Street"
   * was cut to "Turn left onto Little C…" (C89). Road types are shortened as on Australian signs,
   * and "Turn left onto" says just "Left onto".
   */
  fun shortCue(cue: String): String {
    var c = cue.replace(Regex("^Turn (slight |sharp )?(left|right)")) { m -> (m.groupValues[1] + m.groupValues[2]).replaceFirstChar { it.uppercase() } }
    for ((long, short) in SHORT_ROADS) c = c.replace(long, short)
    return c
  }
}
