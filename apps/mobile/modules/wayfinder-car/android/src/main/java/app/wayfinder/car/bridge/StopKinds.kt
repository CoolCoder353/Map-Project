package app.wayfinder.car.bridge

/** A kind of place to stop at during a trip: [id] as the phone takes it, [label] as the car shows it. */
data class StopKind(val id: String, val label: String)

/**
 * The kinds "Add stop" offers, as the phone's own Add a stop does (STOP_KINDS in
 * packages/shared/src/stops.ts). Both test suites check them against fixtures/stop-kinds.json.
 */
object StopKinds {
  val ALL = listOf(
    StopKind("fuel", "Petrol"),
    StopKind("charging", "EV charging"),
    StopKind("food", "Food"),
    StopKind("coffee", "Coffee"),
    StopKind("toilets", "Toilets"),
  )
}
