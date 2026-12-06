package app.wayfinder.car.screens

import androidx.car.app.model.Action
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.Row
import androidx.car.app.navigation.model.PlaceListNavigationTemplate
import androidx.car.app.testing.ScreenController
import androidx.car.app.testing.TestScreenManager
import androidx.lifecycle.Lifecycle
import app.wayfinder.car.*
import app.wayfinder.car.bridge.CarPlace
import app.wayfinder.car.bridge.LngLat
import app.wayfinder.car.bridge.StopKinds
import app.wayfinder.car.map.MapScene
import app.wayfinder.car.nav.ManeuverIcons
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StopScreensTest {
  private val carContext = newCarContext()
  private val api = FakeCarApi().also { it.navigation = Samples.nav() }
  private val scenes = RecordingScenes()
  private val manager get() = carContext.getCarService(TestScreenManager::class.java)
  private val shell = CarPlace("f1", "Shell Hawthorne", "+4 min · 2.0 km ahead", LngLat(153.05, -27.45), 2000.0)

  @Test fun theKindsOpenThePlacesOfThatKindAlongTheWay() {
    val kinds = AddStopScreen(carContext, api, scenes).also { ScreenController(it).moveToState(Lifecycle.State.STARTED) }
    val t = kinds.onGetTemplate() as PlaceListNavigationTemplate
    assertEquals(AddStopScreen.TITLE, t.title.text())
    val rows = t.itemList!!.items.map { it as Row }
    assertEquals(StopKinds.ALL.map { it.label }, rows.map { it.title.text() })
    assertEquals(Action.BACK, t.headerAction)
    rows[0].click()
    val list = manager.screensPushed.last() as PickScreen<*>
    ScreenController(list).moveToState(Lifecycle.State.STARTED)
    assertEquals("stopsAlong fuel", api.calls.last())
    api.answer("stopsAlong", listOf(shell))
    val found = list.onGetTemplate() as PlaceListNavigationTemplate
    assertEquals("Petrol along the way", found.title.text())
    assertEquals("+4 min · 2.0 km ahead", (found.itemList!!.items[0] as Row).texts[0].text())
    assertEquals(MapScene.Places(listOf(shell)), scenes.shown.last())
    (found.itemList!!.items[0] as Row).click()
    assertTrue(manager.screensPushed.last() is AddingStopScreen)
  }

  @Test fun saysWhenThereIsNothingOfThatKindAhead() {
    val list = StopScreens.along(carContext, api, scenes, StopKinds.ALL.first { it.id == "coffee" }).also { ScreenController(it).moveToState(Lifecycle.State.STARTED) }
    api.answer("stopsAlong", emptyList<CarPlace>())
    assertEquals("No coffee open near the road ahead.", (list.onGetTemplate() as PlaceListNavigationTemplate).itemList!!.noItemsMessage.text())
  }

  @Test fun addingGoesBackToTheDirections() {
    // Each pushed as the car does (ScreenController pushes it), then the list a stop was picked from.
    val nav = NavigationScreen(carContext, api, scenes, ManeuverIcons(carContext)).also { ScreenController(it).moveToState(Lifecycle.State.STARTED) }
    ScreenController(AddStopScreen(carContext, api, scenes)).moveToState(Lifecycle.State.STARTED)
    ScreenController(StopScreens.along(carContext, api, scenes, StopKinds.ALL[0])).moveToState(Lifecycle.State.STARTED)
    val adding = AddingStopScreen(carContext, api, shell).also { ScreenController(it).moveToState(Lifecycle.State.STARTED) }
    assertEquals("addStop f1", api.calls.last())
    val waiting = adding.onGetTemplate() as MessageTemplate
    assertTrue(waiting.isLoading)
    assertEquals("Adding Shell Hawthorne…", waiting.message.text())
    api.answer("addStop", Unit)
    assertSame(nav, manager.top)
  }

  @Test fun saysWhyAStopCouldNotBeAddedAndTriesAgain() {
    val adding = AddingStopScreen(carContext, api, shell).also { ScreenController(it).moveToState(Lifecycle.State.STARTED) }
    api.fail("addStop", "Finding a new route. Try again in a moment.")
    val t = adding.onGetTemplate() as MessageTemplate
    assertEquals("Finding a new route. Try again in a moment.", t.message.text())
    t.actions[0].click()
    assertEquals(2, api.calls.count { it == "addStop f1" })
    assertTrue((adding.onGetTemplate() as MessageTemplate).isLoading)
  }
}
