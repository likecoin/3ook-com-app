package expo.modules.whatsappstickers

import java.io.File
import java.io.IOException
import java.nio.file.Files
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class StickerPackStoreTest {
  @get:Rule
  val temp = TemporaryFolder()

  private lateinit var root: File
  private lateinit var source: File
  private lateinit var store: StickerPackStore

  @Before
  fun setUp() {
    root = File(temp.root, "whatsapp-stickers")
    source = temp.newFolder("download")
    store = StickerPackStore(root)
    writeSource("tray.png", "tray v1")
    writeSource("a.webp", "a v1")
    writeSource("b.webp", "b v1")
    writeSource("c.webp", "c v1")
  }

  private fun writeSource(name: String, content: String) = File(source, name).writeText(content)

  private fun pack(
    identifier: String = "q-agent",
    imageDataVersion: String = "1",
    trayFile: String = "tray.png",
    files: List<String> = listOf("a.webp", "b.webp", "c.webp"),
  ) = StickerPack(
    identifier = identifier,
    name = "Q Agent",
    publisher = "3ook.com",
    animated = true,
    imageDataVersion = imageDataVersion,
    publisherWebsite = "https://3ook.com",
    privacyPolicyWebsite = null,
    licenseAgreementWebsite = null,
    iosStoreLink = "https://apps.apple.com/app/id6757783481",
    androidStoreLink = "https://play.google.com/store/apps/details?id=land.liker.book3app",
    trayFile = trayFile,
    stickers = files.map { Sticker(it, listOf("😀", "🎉"), if (it == "a.webp") "A wave" else null) },
  )

  private fun directoryUri() = source.toURI().toString()

  private fun findFile(identifier: String, fileName: String): File? = store.openFile(identifier, fileName) { it }

  private fun content(identifier: String, fileName: String) = findFile(identifier, fileName)?.readText()

  private fun packDirectory() = File(root, "q-agent")

  private fun assertVersion1IsReadable() {
    val stored = store.read("q-agent")!!
    assertEquals("1", stored.imageDataVersion)
    assertEquals("tray v1", content("q-agent", stored.trayFile))
    assertEquals(
      listOf("a v1", "b v1", "c v1"),
      stored.stickers.map { content("q-agent", it.file) },
    )
  }

  @Test
  fun `installs a pack and reads its metadata back`() {
    store.install(pack(), directoryUri())

    val stored = store.read("q-agent")!!
    assertEquals(pack(), stored.copy(trayFile = "tray.png", stickers = pack().stickers))
    assertEquals(
      pack().stickers.map { it.emojis to it.accessibilityText },
      stored.stickers.map { it.emojis to it.accessibilityText },
    )
    assertTrue(stored.trayFile.endsWith(".png"))
    assertTrue(stored.stickers.all { it.file.endsWith(".webp") })
    assertVersion1IsReadable()
  }

  @Test
  fun `accepts the two-slash file URI form Expo uses`() {
    store.install(pack(), "file://${source.path}/")

    assertVersion1IsReadable()
  }

  @Test
  fun `decodes percent escapes in the directory URI`() {
    val spaced = temp.newFolder("my packs")
    source.listFiles()!!.forEach { it.copyTo(File(spaced, it.name)) }

    store.install(pack(), "file://${temp.root.path}/my%20packs")

    assertVersion1IsReadable()
  }

  @Test
  fun `update replaces the pack and drops files it no longer references`() {
    store.install(pack(), directoryUri())
    val old = store.read("q-agent")!!
    writeSource("a.webp", "a v2")

    store.install(pack(imageDataVersion = "2", files = listOf("a.webp", "b.webp", "c.webp")), directoryUri())

    val updated = store.read("q-agent")!!
    assertEquals("2", updated.imageDataVersion)
    assertEquals("a v2", content("q-agent", updated.stickers[0].file))
    assertNotEquals(old.stickers[0].file, updated.stickers[0].file)
    assertNull(findFile("q-agent", old.stickers[0].file))
    val expected = updated.stickers.map { it.file }.toSet() + updated.trayFile + "contents.json"
    assertEquals(expected, packDirectory().list()!!.toSet())
  }

  @Test
  fun `re-installing identical images keeps their names`() {
    store.install(pack(), directoryUri())
    val first = store.read("q-agent")

    store.install(pack(), directoryUri())

    assertEquals(first, store.read("q-agent"))
    assertVersion1IsReadable()
  }

  @Test
  fun `stickers with identical images get separate names`() {
    writeSource("b.webp", "a v1")

    store.install(pack(), directoryUri())

    val names = store.read("q-agent")!!.stickers.map { it.file }
    assertEquals(3, names.toSet().size)
  }

  @Test
  fun `a missing image midway keeps the old pack and leaves no debris`() {
    store.install(pack(), directoryUri())
    val before = packDirectory().list()!!.toSet()
    writeSource("a.webp", "a v2")

    assertThrows(InvalidStickerPackException::class.java) {
      store.install(pack(imageDataVersion = "2", files = listOf("a.webp", "missing.webp")), directoryUri())
    }

    assertVersion1IsReadable()
    assertEquals(before, packDirectory().list()!!.toSet())
  }

  @Test
  fun `a failing metadata write keeps the old pack`() {
    store.install(pack(), directoryUri())
    writeSource("a.webp", "a v2")
    // A non-empty folder cannot be opened for writing nor replaced.
    File(packDirectory(), "contents.json.tmp/blocker").mkdirs()

    assertThrows(Exception::class.java) {
      store.install(pack(imageDataVersion = "2"), directoryUri())
    }

    assertVersion1IsReadable()
  }

  @Test
  fun `a failing metadata swap keeps the old images`() {
    store.install(pack(), directoryUri())
    val contents = File(packDirectory(), "contents.json")
    val saved = contents.readText()
    val images = packDirectory().list()!!.toSet() - "contents.json"
    writeSource("a.webp", "a v2")
    contents.delete()
    File(contents, "blocker").mkdirs()

    assertThrows(Exception::class.java) {
      store.install(pack(imageDataVersion = "2"), directoryUri())
    }

    contents.deleteRecursively()
    assertEquals(images, packDirectory().list()!!.toSet())
    contents.writeText(saved)
    assertVersion1IsReadable()
  }

  @Test
  fun `debris of a killed install is ignored and cleaned by the next one`() {
    store.install(pack(), directoryUri())
    File(packDirectory(), "contents.json.tmp").writeText("{\"identif")
    File(packDirectory(), "image.tmp").writeText("half an image")
    File(packDirectory(), "sticker-01-dead.webp").writeText("orphan")

    assertVersion1IsReadable()
    assertNull(findFile("q-agent", "sticker-01-dead.webp"))

    store.install(pack(), directoryUri())
    assertVersion1IsReadable()
    assertEquals(5, packDirectory().list()!!.size)
  }

  @Test
  fun `a failed first install leaves no readable pack`() {
    assertThrows(InvalidStickerPackException::class.java) {
      store.install(pack(files = listOf("missing.webp")), directoryUri())
    }

    assertNull(store.read("q-agent"))
    assertEquals(emptyList<StickerPack>(), store.readAll())
    assertFalse(packDirectory().exists())
  }

  @Test
  fun `serves only files listed in metadata`() {
    store.install(pack(), directoryUri())
    File(packDirectory(), "extra.webp").writeText("not listed")
    File(root, "secret.webp").writeText("secret")

    listOf("extra.webp", "contents.json", "../secret.webp", "", ".", "..", "/etc/hosts", "a.webp").forEach {
      assertNull("served $it", findFile("q-agent", it))
    }
    assertNull(findFile("other", store.read("q-agent")!!.trayFile))
  }

  @Test
  fun `does not serve traversal names even when metadata lists them`() {
    store.install(pack(), directoryUri())
    File(root, "secret.png").writeText("secret")
    val contents = File(packDirectory(), "contents.json")
    val json = JSONObject(contents.readText())
    contents.writeText(json.put("tray_file", "../secret.png").toString())

    assertNull(findFile("q-agent", "../secret.png"))
  }

  @Test
  fun `does not follow a symlink out of the pack`() {
    store.install(pack(), directoryUri())
    val secret = temp.newFile("secret.png").apply { writeText("secret") }
    val tray = File(packDirectory(), store.read("q-agent")!!.trayFile)
    tray.delete()
    Files.createSymbolicLink(tray.toPath(), secret.toPath())

    assertNull(findFile("q-agent", tray.name))
  }

  @Test
  fun `does not read a pack whose folder is a symlink out of the root`() {
    store.install(pack(), directoryUri())
    val moved = File(temp.root, "elsewhere")
    assertTrue(packDirectory().renameTo(moved))
    Files.createSymbolicLink(packDirectory().toPath(), moved.toPath())

    assertNull(store.read("q-agent"))
    assertEquals(emptyList<StickerPack>(), store.readAll())
  }

  @Test
  fun `rejects unsafe identifiers on read and install`() {
    listOf("", ".", "..", "../q-agent", "a/b", "a b", "q-agent\n", "a".repeat(129)).forEach {
      assertNull(store.read(it))
      assertNull(findFile(it, "tray.png"))
      assertThrows(InvalidStickerPackException::class.java) {
        store.install(pack(identifier = it), directoryUri())
      }
    }
    assertTrue(StickerPackStore.isValidIdentifier("a".repeat(128)))
    assertTrue(StickerPackStore.isValidIdentifier("Q_agent-1.0"))
  }

  @Test
  fun `rejects unsafe source names, directories and empty packs`() {
    temp.newFile("outside.webp").writeText("outside")
    listOf("../outside.webp", "", ".", "..", "x\\y.webp").forEach {
      assertThrows(InvalidStickerPackException::class.java) {
        store.install(pack(files = listOf(it)), directoryUri())
      }
      assertThrows(InvalidStickerPackException::class.java) {
        store.install(pack(trayFile = it), directoryUri())
      }
    }
    listOf("", "https://3ook.com/x", source.path, "content://x/y", "file://host/x", "not a uri").forEach {
      assertThrows(InvalidStickerPackException::class.java) { store.install(pack(), it) }
    }
    assertThrows(InvalidStickerPackException::class.java) {
      store.install(pack(files = emptyList()), directoryUri())
    }
  }

  @Test
  fun `lists every readable pack and skips broken ones`() {
    store.install(pack(), directoryUri())
    store.install(pack(identifier = "another"), directoryUri())
    File(root, "broken").mkdirs()
    File(root, "broken/contents.json").writeText("{")
    File(root, "renamed").mkdirs()
    File(packDirectory(), "contents.json").copyTo(File(root, "renamed/contents.json"))

    assertEquals(listOf("another", "q-agent"), store.readAll().map { it.identifier })
  }

  @Test
  fun `copies bytes unchanged`() {
    val bytes = ByteArray(300_000) { (it * 31).toByte() }
    File(source, "a.webp").writeBytes(bytes)

    store.install(pack(), directoryUri())

    val name = store.read("q-agent")!!.stickers[0].file
    assertArrayEquals(bytes, findFile("q-agent", name)!!.readBytes())
  }

  @Test
  fun `an update cannot remove a file between lookup and open`() {
    store.install(pack(), directoryUri())
    val oldName = store.read("q-agent")!!.stickers[0].file
    writeSource("a.webp", "a v2")
    val update = Thread { store.install(pack(imageDataVersion = "2"), directoryUri()) }

    val opened = store.openFile("q-agent", oldName) { file ->
      update.start()
      // Let the update get as far as it can: past copying and the metadata swap, then stopped or done.
      waitUntil { store.read("q-agent")?.imageDataVersion == "2" }
      waitUntil { update.state == Thread.State.BLOCKED || update.state == Thread.State.TERMINATED }
      file.inputStream()
    }

    update.join(WAIT_MS)
    assertFalse(update.isAlive)
    assertNull(findFile("q-agent", oldName))
    assertFalse(File(packDirectory(), oldName).exists())
    // An open descriptor outlives the file.
    assertEquals("a v1", opened!!.use { it.readBytes().decodeToString() })
  }

  @Test
  fun `opening is released when the opener fails`() {
    store.install(pack(), directoryUri())
    val name = store.read("q-agent")!!.trayFile

    assertThrows(IOException::class.java) { store.openFile("q-agent", name) { throw IOException("no") } }

    val update = Thread { store.install(pack(imageDataVersion = "2"), directoryUri()) }
    update.start()
    update.join(WAIT_MS)
    assertEquals("2", store.read("q-agent")!!.imageDataVersion)
  }

  private fun waitUntil(condition: () -> Boolean) {
    val deadline = System.nanoTime() + WAIT_MS * 1_000_000
    while (!condition()) {
      assertTrue("timed out", System.nanoTime() < deadline)
      Thread.sleep(1)
    }
  }

  private companion object {
    const val WAIT_MS = 5_000L
  }
}
