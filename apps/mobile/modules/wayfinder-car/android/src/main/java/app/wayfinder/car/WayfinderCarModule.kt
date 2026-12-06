package app.wayfinder.car

import app.wayfinder.car.bridge.CarBridge
import app.wayfinder.car.bridge.ReactBoot
import app.wayfinder.car.voice.NavVoice
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The JavaScript side's handle on the car app. */
class WayfinderCarModule : Module() {
  private val voiceLazy = lazy { NavVoice(appContext.reactContext!!) }
  private val phoneLocation = lazy { PhoneLocation(LocationManagerFixSource(appContext.reactContext!!)) { sendEvent("onPhoneFix", it) } }

  override fun definition() = ModuleDefinition {
    Name("WayfinderCar")
    Events("onCall", "onPhoneFix")

    // JavaScript calls this once it is listening; anything the car asked meanwhile goes out now.
    Function("ready") {
      CarBridge.shared.connect { id, method, params ->
        sendEvent("onCall", mapOf("id" to id, "method" to method, "params" to params))
      }
    }
    Function("resolve") { id: String, json: String -> CarBridge.shared.resolve(id, json) }
    Function("reject") { id: String, message: String -> CarBridge.shared.reject(id, message) }
    Function("setNavigation") { json: String? -> CarBridge.shared.setNavigation(json) }

    // Directions go through the app's own voice so the music dips. Before the app context exists
    // there is nothing to speak with, so a request then is dropped rather than crashing.
    Function("speak") { text: String -> if (appContext.reactContext != null) voiceLazy.value.speak(text) }
    Function("stopSpeaking") { if (voiceLazy.isInitialized()) voiceLazy.value.stop() }
    // Going over the limit, where the driver has the chime on (Settings).
    Function("chime") { if (appContext.reactContext != null) voiceLazy.value.chime() }

    // The phone's positions for a trip, as onPhoneFix events that keep coming with the phone locked
    // (see PhoneLocation). False when they can't start.
    Function("watchPhoneLocation") { appContext.reactContext != null && phoneLocation.value.start() }
    Function("stopPhoneLocation") { if (phoneLocation.isInitialized()) phoneLocation.value.stop() }

    // See src/lib/keepTimers.ts.
    Function("keepTimersRunning") { appContext.reactContext?.let(ReactBoot::keepTimersRunning) }

    OnDestroy {
      if (phoneLocation.isInitialized()) phoneLocation.value.stop()
      CarBridge.shared.disconnect()
      if (voiceLazy.isInitialized()) voiceLazy.value.shutdown()
    }
  }
}
