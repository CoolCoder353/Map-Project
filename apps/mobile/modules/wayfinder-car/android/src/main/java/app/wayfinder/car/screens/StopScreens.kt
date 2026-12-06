package app.wayfinder.car.screens

import androidx.car.app.CarContext
import androidx.car.app.Screen
import androidx.car.app.model.Action
import androidx.car.app.model.ItemList
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.Template
import androidx.car.app.navigation.model.PlaceListNavigationTemplate
import app.wayfinder.car.bridge.CarApi
import app.wayfinder.car.bridge.CarPlace
import app.wayfinder.car.bridge.StopKind
import app.wayfinder.car.bridge.StopKinds
import app.wayfinder.car.map.LastPosition
import app.wayfinder.car.map.MapScene
import app.wayfinder.car.map.MapScenes

/** A screen that is only of use while the trip runs: closed with the directions when it ends. */
interface DuringTrip

/**
 * "Add stop" during a trip: a kind of place, then the places of that kind along the rest of the
 * route, each with the time it adds and how far ahead it is (least time first), then back to the
 * directions going by the one chosen. Three taps, as Google Maps' own.
 */
class AddStopScreen(
  carContext: CarContext,
  private val api: CarApi,
  private val map: MapScenes,
) : Screen(carContext), DuringTrip {
  override fun onGetTemplate(): Template {
    val list = ItemList.Builder()
    StopKinds.ALL.forEach { kind -> list.addItem(row(kind.label, browsable = true) { screenManager.push(StopScreens.along(carContext, api, map, kind)) }) }
    return PlaceListNavigationTemplate.Builder().setTitle(TITLE).setHeaderAction(Action.BACK).setItemList(list.build()).build()
  }

  companion object {
    const val TITLE = "Add a stop"
  }
}

object StopScreens {
  /** The places of [kind] along the way; choosing one adds it. */
  fun along(carContext: CarContext, api: CarApi, map: MapScenes, kind: StopKind): PickScreen<CarPlace> = object : PickScreen<CarPlace>(
    carContext, map, "${kind.label} along the way", "No ${kind.label.lowercase()} open near the road ahead.",
    load = { done -> api.stopsAlong(kind.id, done) },
    describe = { it.name to it.detail },
    scene = { MapScene.Places(it, LastPosition.at) },
    pick = { AddingStopScreen(carContext, api, it) },
  ), DuringTrip {}
}

/**
 * Asks the phone to add [place] and says so while it does (a new route takes a moment), then goes
 * back to the directions, which say "Stop added". If it can't be added, says why, with Try again.
 */
class AddingStopScreen(
  carContext: CarContext,
  private val api: CarApi,
  private val place: CarPlace,
) : Screen(carContext), DuringTrip {
  private var failed: String? = null

  init {
    whenCreated { add() }
  }

  internal fun add() {
    failed = null
    invalidate()
    api.addStop(place) { r ->
      r.fold(
        // Back to the directions, past the lists.
        { screenManager.popTo(NavigationScreen.MARKER) },
        {
          failed = it.message ?: FAILED
          invalidate()
        },
      )
    }
  }

  override fun onGetTemplate(): Template {
    val b = MessageTemplate.Builder(failed ?: "Adding ${place.name}…").setTitle(TITLE).setHeaderAction(Action.BACK)
    if (failed == null) return b.setLoading(true).build()
    return b.addAction(Action.Builder().setTitle("Try again").setOnClickListener { add() }.build()).build()
  }

  companion object {
    const val TITLE = "Add a stop"
    const val FAILED = "Couldn’t add that stop. Try again."
  }
}
