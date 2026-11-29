package expo.modules.whatsappstickers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StickerPathTest {
  @Test
  fun `matches official paths`() {
    assertEquals(StickerPath.AllPacks, StickerPath.parse(listOf("metadata")))
    assertEquals(StickerPath.Pack("q-agent"), StickerPath.parse(listOf("metadata", "q-agent")))
    assertEquals(StickerPath.Stickers("q-agent"), StickerPath.parse(listOf("stickers", "q-agent")))
    assertEquals(
      StickerPath.Asset("q-agent", "tray.png"),
      StickerPath.parse(listOf("stickers_asset", "q-agent", "tray.png")),
    )
  }

  @Test
  fun `rejects everything else`() {
    listOf(
      emptyList(),
      listOf("stickers"),
      listOf("stickers_asset", "q-agent"),
      listOf("metadata", "q-agent", "x"),
      listOf("stickers_asset", "q-agent", "x", "y"),
      listOf("other", "q-agent"),
      listOf("metadata", ".."),
      listOf("stickers", "../q-agent"),
      listOf("stickers_asset", "q-agent", "../secret.png"),
      listOf("stickers_asset", "q-agent", ".."),
    ).forEach { assertNull("matched $it", StickerPath.parse(it)) }
  }

  @Test
  fun `derives asset types from extensions`() {
    assertEquals("image/png", StickerPath.Asset("q-agent", "tray.png").mimeType)
    assertEquals("image/webp", StickerPath.Asset("q-agent", "a.webp").mimeType)
  }
}
