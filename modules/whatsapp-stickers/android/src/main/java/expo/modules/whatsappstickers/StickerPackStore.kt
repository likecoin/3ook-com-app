package expo.modules.whatsappstickers

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI
import java.net.URISyntaxException
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal data class Sticker(
  val file: String,
  val emojis: List<String>,
  val accessibilityText: String?,
)

internal data class StickerPack(
  val identifier: String,
  val name: String,
  val publisher: String,
  val animated: Boolean,
  val imageDataVersion: String,
  val publisherWebsite: String?,
  val privacyPolicyWebsite: String?,
  val licenseAgreementWebsite: String?,
  val iosStoreLink: String,
  val androidStoreLink: String,
  val trayFile: String,
  val stickers: List<Sticker>,
)

internal class InvalidStickerPackException(message: String) : Exception(message)

/**
 * Packs live in `<root>/<identifier>/`, described by a `contents.json` that is replaced last,
 * so readers see either the old pack or the new one.
 */
internal class StickerPackStore(private val root: File) {
  /** Copies the images named by [pack] from [directoryUri] and makes them the current version. */
  fun install(pack: StickerPack, directoryUri: String): Unit = synchronized(installLock) {
    val target = packDirectory(pack.identifier) ?: throw InvalidStickerPackException("identifier is not allowed")
    if (pack.stickers.isEmpty()) {
      throw InvalidStickerPackException("pack has no stickers")
    }
    val source = parseDirectory(directoryUri)
    if (!target.isDirectory && !target.mkdirs()) {
      throw IOException("Cannot create sticker pack folder")
    }

    val created = mutableListOf<File>()
    val installed = try {
      pack.copy(
        trayFile = copyImage(source, pack.trayFile, target, "tray", "png", created),
        stickers = pack.stickers.mapIndexed { index, sticker ->
          sticker.copy(file = copyImage(source, sticker.file, target, "sticker-$index", "webp", created))
        },
      ).also { replaceContents(target, it) }
    } catch (error: Exception) {
      created.forEach { it.delete() }
      File(target, IMAGE_TEMP_FILE).delete()
      File(target, CONTENTS_TEMP_FILE).delete()
      // Fails unless empty, which is only the case for a first install.
      target.delete()
      throw error
    }

    val kept = installed.fileNames + CONTENTS_FILE
    synchronized(pruneLock) {
      target.listFiles()?.filterNot { it.name in kept }?.forEach { it.deleteRecursively() }
    }
  }

  fun readAll(): List<StickerPack> =
    root.list().orEmpty().sorted().mapNotNull { read(it) }

  fun read(identifier: String): StickerPack? {
    val directory = packDirectory(identifier) ?: return null
    val contents = resolveChild(directory, CONTENTS_FILE)?.takeIf { it.isFile } ?: return null
    return try {
      decode(contents.readText()).takeIf { it.identifier == identifier }
    } catch (_: IOException) {
      null
    } catch (_: JSONException) {
      null
    }
  }

  /**
   * Runs [open] on the image, only if the pack's own metadata lists it.
   * An update cannot remove the file until [open] returns, and an open descriptor outlives it.
   */
  fun <T> openFile(identifier: String, fileName: String, open: (File) -> T): T? =
    synchronized(pruneLock) { findFile(identifier, fileName)?.let(open) }

  private fun findFile(identifier: String, fileName: String): File? {
    val pack = read(identifier) ?: return null
    if (fileName !in pack.fileNames) return null
    val directory = packDirectory(identifier) ?: return null
    return resolveChild(directory, fileName)?.takeIf { it.isFile }
  }

  private fun packDirectory(identifier: String): File? =
    identifier.takeIf(::isValidIdentifier)?.let { resolveChild(root, it) }

  private fun copyImage(
    source: File,
    sourceName: String,
    target: File,
    prefix: String,
    extension: String,
    created: MutableList<File>,
  ): String {
    val image = resolveChild(source, sourceName)
      ?: throw InvalidStickerPackException("file name is not allowed: $sourceName")
    if (!image.isFile || !image.canRead()) {
      throw InvalidStickerPackException("file cannot be read: $sourceName")
    }

    val temp = File(target, IMAGE_TEMP_FILE)
    val digest = MessageDigest.getInstance("SHA-256")
    image.inputStream().use { input ->
      FileOutputStream(temp).use { output ->
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          digest.update(buffer, 0, count)
          output.write(buffer, 0, count)
        }
        output.fd.sync()
      }
    }

    // A name derived from the content changes with the image but survives adding the same pack again,
    // so WhatsApp can still resolve names it has already stored.
    val token = digest.digest().take(TOKEN_BYTES).joinToString("") { "%02x".format(it) }
    val file = File(target, "$prefix-$token.$extension")
    if (!file.exists()) {
      created.add(file)
    }
    rename(temp, file)
    return file.name
  }

  private fun replaceContents(target: File, pack: StickerPack) {
    val temp = File(target, CONTENTS_TEMP_FILE)
    FileOutputStream(temp).use { output ->
      output.write(encode(pack).toByteArray())
      output.fd.sync()
    }
    rename(temp, File(target, CONTENTS_FILE))
  }

  private fun rename(from: File, to: File) {
    if (!from.renameTo(to)) {
      throw IOException("Cannot replace ${to.name}")
    }
  }

  companion object {
    private const val CONTENTS_FILE = "contents.json"
    private const val CONTENTS_TEMP_FILE = "contents.json.tmp"
    private const val IMAGE_TEMP_FILE = "image.tmp"
    private const val TOKEN_BYTES = 16
    private val IDENTIFIER_PATTERN = Regex("[A-Za-z0-9_.-]{1,128}")

    // Shared, as a JS reload can briefly leave two module instances alive.
    private val installLock = Any()

    // Separate from installLock, so readers never wait for images to be copied.
    private val pruneLock = Any()

    fun isValidIdentifier(identifier: String): Boolean = (
      IDENTIFIER_PATTERN.matches(identifier) &&
        isValidFileName(identifier)
      )

    fun isValidFileName(name: String): Boolean = (
      name.isNotEmpty() &&
        name != "." &&
        name != ".." &&
        name.none { it == '/' || it == '\\' || it == '\u0000' }
      )

    /** Returns the direct child, or null when the name or a symlink leads elsewhere. */
    private fun resolveChild(parent: File, name: String): File? {
      if (!isValidFileName(name)) return null
      val child = File(parent, name)
      return try {
        child.takeIf { it.canonicalFile == File(parent.canonicalFile, name) }
      } catch (_: IOException) {
        null
      }
    }

    private fun parseDirectory(directoryUri: String): File {
      val uri = try {
        URI(directoryUri)
      } catch (_: URISyntaxException) {
        null
      }
      if (uri?.scheme != "file" || uri.authority != null || uri.path.isNullOrEmpty()) {
        throw InvalidStickerPackException("directory is not a file URI")
      }
      return File(uri.path)
    }

    private val StickerPack.fileNames: Set<String>
      get() = stickers.map { it.file }.toSet() + trayFile

    private fun encode(pack: StickerPack): String =
      JSONObject()
        .put("identifier", pack.identifier)
        .put("name", pack.name)
        .put("publisher", pack.publisher)
        .put("animated", pack.animated)
        .put("image_data_version", pack.imageDataVersion)
        .putOpt("publisher_website", pack.publisherWebsite)
        .putOpt("privacy_policy_website", pack.privacyPolicyWebsite)
        .putOpt("license_agreement_website", pack.licenseAgreementWebsite)
        .put("ios_store_link", pack.iosStoreLink)
        .put("android_store_link", pack.androidStoreLink)
        .put("tray_file", pack.trayFile)
        .put(
          "stickers",
          JSONArray(
            pack.stickers.map {
              JSONObject()
                .put("file", it.file)
                .put("emojis", JSONArray(it.emojis))
                .putOpt("accessibility_text", it.accessibilityText)
            },
          ),
        )
        .toString()

    private fun decode(text: String): StickerPack {
      val json = JSONObject(text)
      val stickers = json.getJSONArray("stickers")
      return StickerPack(
        identifier = json.getString("identifier"),
        name = json.getString("name"),
        publisher = json.getString("publisher"),
        animated = json.getBoolean("animated"),
        imageDataVersion = json.getString("image_data_version"),
        publisherWebsite = json.opt("publisher_website") as? String,
        privacyPolicyWebsite = json.opt("privacy_policy_website") as? String,
        licenseAgreementWebsite = json.opt("license_agreement_website") as? String,
        iosStoreLink = json.getString("ios_store_link"),
        androidStoreLink = json.getString("android_store_link"),
        trayFile = json.getString("tray_file"),
        stickers = List(stickers.length()) { index ->
          val sticker = stickers.getJSONObject(index)
          val emojis = sticker.getJSONArray("emojis")
          Sticker(
            file = sticker.getString("file"),
            emojis = List(emojis.length()) { emojis.getString(it) },
            accessibilityText = sticker.opt("accessibility_text") as? String,
          )
        },
      )
    }
  }
}
