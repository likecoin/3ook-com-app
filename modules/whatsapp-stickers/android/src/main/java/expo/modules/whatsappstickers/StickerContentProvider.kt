package expo.modules.whatsappstickers

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException

/** The paths WhatsApp requests; the names are fixed by its sticker protocol. */
internal sealed interface StickerPath {
  data object AllPacks : StickerPath
  data class Pack(val identifier: String) : StickerPath
  data class Stickers(val identifier: String) : StickerPath
  data class Asset(val identifier: String, val fileName: String) : StickerPath {
    val mimeType: String
      get() = if (fileName.endsWith(".png")) "image/png" else "image/webp"
  }

  companion object {
    const val METADATA = "metadata"
    const val STICKERS = "stickers"
    private const val STICKERS_ASSET = "stickers_asset"

    /** Takes decoded segments, so an escaped slash shows up inside a segment. */
    fun parse(segments: List<String>): StickerPath? {
      if (segments == listOf(METADATA)) return AllPacks

      val identifier = segments.getOrNull(1)?.takeIf(StickerPackStore::isValidIdentifier) ?: return null
      return when {
        segments.size == 2 && segments[0] == METADATA -> Pack(identifier)
        segments.size == 2 && segments[0] == STICKERS -> Stickers(identifier)
        segments.size == 3 && segments[0] == STICKERS_ASSET && StickerPackStore.isValidFileName(segments[2]) ->
          Asset(identifier, segments[2])
        else -> null
      }
    }
  }
}

/** Serves installed packs to WhatsApp, guarded by `com.whatsapp.sticker.READ` in the manifest. */
class StickerContentProvider : ContentProvider() {
  private val requiredContext: Context
    get() = checkNotNull(context)

  private val store: StickerPackStore by lazy { store(requiredContext) }

  override fun onCreate(): Boolean = true

  override fun query(
    uri: Uri,
    projection: Array<out String>?,
    selection: String?,
    selectionArgs: Array<out String>?,
    sortOrder: String?,
  ): Cursor {
    val cursor = when (val path = StickerPath.parse(uri.pathSegments)) {
      is StickerPath.AllPacks -> packCursor(store.readAll())
      is StickerPath.Pack -> packCursor(listOfNotNull(store.read(path.identifier)))
      is StickerPath.Stickers -> stickerCursor(store.read(path.identifier)?.stickers.orEmpty())
      is StickerPath.Asset, null -> throw unknownUri(uri)
    }
    cursor.setNotificationUri(requiredContext.contentResolver, uri)
    return cursor
  }

  override fun openAssetFile(uri: Uri, mode: String): AssetFileDescriptor {
    // The manifest guards reads only, so writes must be refused here.
    if (mode != "r") throw SecurityException("Stickers are read-only")

    val path = StickerPath.parse(uri.pathSegments) as? StickerPath.Asset
    val descriptor = path?.let {
      store.openFile(it.identifier, it.fileName) { file ->
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
      }
    } ?: throw FileNotFoundException("No sticker at $uri")
    return AssetFileDescriptor(descriptor, 0, AssetFileDescriptor.UNKNOWN_LENGTH)
  }

  override fun getType(uri: Uri): String {
    val authority = authority(requiredContext)
    return when (val path = StickerPath.parse(uri.pathSegments)) {
      is StickerPath.AllPacks -> "vnd.android.cursor.dir/vnd.$authority.${StickerPath.METADATA}"
      is StickerPath.Pack -> "vnd.android.cursor.item/vnd.$authority.${StickerPath.METADATA}"
      is StickerPath.Stickers -> "vnd.android.cursor.dir/vnd.$authority.${StickerPath.STICKERS}"
      is StickerPath.Asset -> path.mimeType
      null -> throw unknownUri(uri)
    }
  }

  override fun insert(uri: Uri, values: ContentValues?): Uri =
    throw UnsupportedOperationException("Not supported")

  override fun update(
    uri: Uri,
    values: ContentValues?,
    selection: String?,
    selectionArgs: Array<out String>?,
  ): Int = throw UnsupportedOperationException("Not supported")

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int =
    throw UnsupportedOperationException("Not supported")

  private fun packCursor(packs: List<StickerPack>): Cursor =
    MatrixCursor(PACK_COLUMNS).apply {
      packs.forEach { pack ->
        addRow(
          arrayOf<Any?>(
            pack.identifier,
            pack.name,
            pack.publisher,
            pack.trayFile,
            pack.androidStoreLink,
            pack.iosStoreLink,
            null,
            pack.publisherWebsite,
            pack.privacyPolicyWebsite,
            pack.licenseAgreementWebsite,
            pack.imageDataVersion,
            0,
            if (pack.animated) 1 else 0,
          ),
        )
      }
    }

  private fun stickerCursor(stickers: List<Sticker>): Cursor =
    MatrixCursor(STICKER_COLUMNS).apply {
      stickers.forEach {
        addRow(arrayOf<Any?>(it.file, it.emojis.joinToString(","), it.accessibilityText))
      }
    }

  private fun unknownUri(uri: Uri) = IllegalArgumentException("Unknown URI: $uri")

  companion object {
    private val PACK_COLUMNS = arrayOf(
      "sticker_pack_identifier",
      "sticker_pack_name",
      "sticker_pack_publisher",
      "sticker_pack_icon",
      "android_play_store_link",
      "ios_app_download_link",
      "sticker_pack_publisher_email",
      "sticker_pack_publisher_website",
      "sticker_pack_privacy_policy_website",
      "sticker_pack_license_agreement_website",
      "image_data_version",
      "whatsapp_will_not_cache_stickers",
      "animated_sticker_pack",
    )
    private val STICKER_COLUMNS = arrayOf(
      "sticker_file_name",
      "sticker_emoji",
      "sticker_accessibility_text",
    )

    internal fun authority(context: Context) = "${context.packageName}.whatsappstickers"

    // Auto Backup has a small quota, and packs can be downloaded again.
    internal fun store(context: Context) = StickerPackStore(File(context.noBackupFilesDir, "whatsapp-stickers"))
  }
}
