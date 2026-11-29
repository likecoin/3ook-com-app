package expo.modules.whatsappstickers

import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import expo.modules.kotlin.events.OnActivityResultPayload
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class StickerRecord : Record {
  @Field val file: String = ""
  @Field val emojis: List<String> = emptyList()
  @Field val accessibilityText: String? = null
}

class StickerPackRecord : Record {
  @Field val identifier: String = ""
  @Field val name: String = ""
  @Field val publisher: String = ""
  @Field val animated: Boolean = false
  @Field val imageDataVersion: String = ""
  @Field val publisherWebsite: String? = null
  @Field val privacyPolicyWebsite: String? = null
  @Field val licenseAgreementWebsite: String? = null
  @Field val iosStoreLink: String = ""
  @Field val androidStoreLink: String = ""
  @Field val directory: String = ""
  @Field val trayFile: String = ""
  @Field val stickers: List<StickerRecord> = emptyList()

  internal fun toStickerPack() = StickerPack(
    identifier = identifier,
    name = name,
    publisher = publisher,
    animated = animated,
    imageDataVersion = imageDataVersion,
    publisherWebsite = publisherWebsite,
    privacyPolicyWebsite = privacyPolicyWebsite,
    licenseAgreementWebsite = licenseAgreementWebsite,
    iosStoreLink = iosStoreLink,
    androidStoreLink = androidStoreLink,
    trayFile = trayFile,
    stickers = stickers.map { Sticker(it.file, it.emojis, it.accessibilityText) },
  )
}

class WhatsAppStickersModule : Module() {
  private class PendingRequest(val requestCode: Int) {
    val result = CompletableDeferred<OnActivityResultPayload>()
  }

  /**
   * Expo's `OnActivityDestroys` misses an activity destroyed after its replacement has resumed.
   * A configuration change is not a loss, as Android delivers the result to the recreated activity.
   */
  private class DestroyWatcher(
    private val activityClass: Class<out Activity>,
    private val onDestroyed: () -> Unit,
  ) : Application.ActivityLifecycleCallbacks {
    override fun onActivityDestroyed(activity: Activity) {
      if (activity.javaClass == activityClass && !activity.isChangingConfigurations) onDestroyed()
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
  }

  private val isBusy = AtomicBoolean(false)

  // Only touched on the main thread, where Android delivers activity results and lifecycle.
  private var pending: PendingRequest? = null

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("WhatsAppStickers")

    AsyncFunction("isWhatsAppInstalled") {
      installedWhatsApps().isNotEmpty()
    }

    AsyncFunction("sendStickerPack") Coroutine { pack: StickerPackRecord ->
      if (!isBusy.compareAndSet(false, true)) throw busyError()
      try {
        send(pack)
      } finally {
        isBusy.set(false)
      }
    }

    OnActivityResult { _, payload ->
      pending?.takeIf { it.requestCode == payload.requestCode }?.result?.complete(payload)
    }
  }

  private suspend fun send(pack: StickerPackRecord): String {
    val packages = installedWhatsApps()
    if (packages.isEmpty()) throw notInstalledError()

    val store = StickerContentProvider.store(context)
    withContext(Dispatchers.IO) {
      try {
        store.install(pack.toStickerPack(), pack.directory)
      } catch (error: InvalidStickerPackException) {
        throw invalidPackError(error.message)
      }
    }

    val payload = withContext(Dispatchers.Main.immediate) {
      awaitActivityResult(enableIntent(pack, packages))
    }
    return resolveResult(payload)
  }

  private suspend fun awaitActivityResult(intent: Intent): OnActivityResultPayload {
    val activity = appContext.currentActivity?.takeUnless { it.isFinishing || it.isDestroyed }
      ?: throw Exceptions.MissingActivity()

    // A fresh code per request keeps a late result of an abandoned one from settling the next.
    val request = PendingRequest(FIRST_REQUEST_CODE + requestCount++ % REQUEST_CODE_COUNT)
    val destroyWatcher = DestroyWatcher(activity.javaClass) {
      request.result.completeExceptionally(activityDestroyedError())
    }
    pending = request
    activity.application.registerActivityLifecycleCallbacks(destroyWatcher)
    try {
      activity.startActivityForResult(intent, request.requestCode)
      return request.result.await()
    } catch (_: ActivityNotFoundException) {
      throw notInstalledError()
    } finally {
      activity.application.unregisterActivityLifecycleCallbacks(destroyWatcher)
      pending = null
    }
  }

  private fun enableIntent(pack: StickerPackRecord, packages: List<String>): Intent {
    val intent = Intent(ACTION_ENABLE_STICKER_PACK)
      .putExtra("sticker_pack_id", pack.identifier)
      .putExtra("sticker_pack_authority", StickerContentProvider.authority(context))
      .putExtra("sticker_pack_name", pack.name)
    // The chooser shows even when one WhatsApp is the default handler.
    return if (packages.size == 1) intent.setPackage(packages.single()) else Intent.createChooser(intent, null)
  }

  private fun resolveResult(payload: OnActivityResultPayload): String {
    if (payload.resultCode == Activity.RESULT_OK) return "added"

    val validationError = payload.data?.getStringExtra("validation_error")
    if (validationError != null) throw invalidPackError(validationError)
    return "cancelled"
  }

  private fun installedWhatsApps(): List<String> = WHATSAPP_PACKAGES.filter { packageName ->
    try {
      context.packageManager.getApplicationInfo(packageName, 0).enabled
    } catch (_: PackageManager.NameNotFoundException) {
      false
    }
  }

  private fun busyError() =
    CodedException("ERR_BUSY", "A sticker pack is already being sent", null)

  private fun notInstalledError() =
    CodedException("ERR_WHATSAPP_NOT_INSTALLED", "WhatsApp could not be opened", null)

  private fun invalidPackError(reason: String?) =
    CodedException("ERR_INVALID_PACK", "Invalid sticker pack: $reason", null)

  private fun activityDestroyedError() =
    CodedException("ERR_ACTIVITY_DESTROYED", "The activity was destroyed before WhatsApp replied", null)

  companion object {
    private const val ACTION_ENABLE_STICKER_PACK = "com.whatsapp.intent.action.ENABLE_STICKER_PACK"
    private const val FIRST_REQUEST_CODE = 0x5740
    private const val REQUEST_CODE_COUNT = 64
    private val WHATSAPP_PACKAGES = listOf("com.whatsapp", "com.whatsapp.w4b")

    // Shared, so a module created by a JS reload does not reuse the code of a request still open.
    // Only touched on the main thread.
    private var requestCount = 0
  }
}
