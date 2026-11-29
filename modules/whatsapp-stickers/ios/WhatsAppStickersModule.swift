import ExpoModulesCore
import UIKit

struct StickerRecord: Record {
  @Field var file: String = ""
  @Field var emojis: [String] = []
  @Field var accessibilityText: String?
}

struct StickerPackRecord: Record {
  @Field var identifier: String = ""
  @Field var name: String = ""
  @Field var publisher: String = ""
  @Field var animated: Bool = false
  @Field var publisherWebsite: String?
  @Field var privacyPolicyWebsite: String?
  @Field var licenseAgreementWebsite: String?
  @Field var iosStoreLink: String = ""
  @Field var androidStoreLink: String = ""
  @Field var directory: String = ""
  @Field var trayFile: String = ""
  @Field var stickers: [StickerRecord] = []
}

public class WhatsAppStickersModule: Module {
  private static let pasteboardType = "net.whatsapp.third-party.sticker-pack"
  private static let pasteboardLifetime: TimeInterval = 60
  private static let stickerPackURL = URL(string: "whatsapp://stickerPack")!

  private let busyLock = NSLock()
  private var isBusy = false

  public func definition() -> ModuleDefinition {
    Name("WhatsAppStickers")

    AsyncFunction("isWhatsAppInstalled") { () -> Bool in
      UIApplication.shared.canOpenURL(Self.stickerPackURL)
    }
    .runOnQueue(.main)

    // Swift concurrency runs this body off the main thread,
    // so reading and encoding up to 15 MB of images does not block the UI.
    AsyncFunction("sendStickerPack") { (pack: StickerPackRecord) async throws -> String in
      guard self.beginSending() else { throw Self.busyError() }
      defer { self.endSending() }

      let data = try Self.encode(pack)
      guard await Self.handOff(data) else { throw Self.notInstalledError() }
      return "handedOff"
    }
  }

  private func beginSending() -> Bool {
    busyLock.withLock {
      if isBusy { return false }
      isBusy = true
      return true
    }
  }

  private func endSending() {
    busyLock.withLock { isBusy = false }
  }

  private static func encode(_ pack: StickerPackRecord) throws -> Data {
    guard let directory = URL(string: pack.directory), directory.isFileURL else {
      throw invalidPackError("directory is not a file URI")
    }
    guard !pack.stickers.isEmpty else {
      throw invalidPackError("pack has no stickers")
    }

    var json: [String: Any] = [
      "ios_app_store_link": pack.iosStoreLink,
      "android_play_store_link": pack.androidStoreLink,
      "identifier": pack.identifier,
      "name": pack.name,
      "publisher": pack.publisher,
      "tray_image": try readBase64(pack.trayFile, in: directory),
      "stickers": try pack.stickers.map { sticker in
        var item: [String: Any] = [
          "image_data": try readBase64(sticker.file, in: directory),
          "emojis": sticker.emojis,
        ]
        item["accessibility_text"] = sticker.accessibilityText
        return item
      },
    ]
    json["publisher_website"] = pack.publisherWebsite
    json["privacy_policy_website"] = pack.privacyPolicyWebsite
    json["license_agreement_website"] = pack.licenseAgreementWebsite
    if pack.animated {
      json["animated_sticker_pack"] = true
    }

    do {
      return try JSONSerialization.data(withJSONObject: json)
    } catch {
      throw invalidPackError("pack cannot be encoded as JSON")
    }
  }

  private static func readBase64(_ fileName: String, in directory: URL) throws -> String {
    guard
      !fileName.isEmpty,
      fileName != ".",
      fileName != "..",
      !fileName.contains("/"),
      !fileName.contains("\\")
    else {
      throw invalidPackError("file name is not allowed: \(fileName)")
    }
    do {
      return try Data(contentsOf: directory.appendingPathComponent(fileName)).base64EncodedString()
    } catch {
      throw invalidPackError("file cannot be read: \(fileName)")
    }
  }

  /// Returns whether WhatsApp was opened with the pack.
  @MainActor
  private static func handOff(_ data: Data) async -> Bool {
    // Checked first so a missing WhatsApp does not cost the user their clipboard.
    guard UIApplication.shared.canOpenURL(stickerPackURL) else { return false }

    UIPasteboard.general.setItems(
      [[pasteboardType: data]],
      options: [
        .localOnly: true,
        .expirationDate: Date(timeIntervalSinceNow: pasteboardLifetime),
      ]
    )
    return await UIApplication.shared.open(stickerPackURL)
  }

  private static func busyError() -> Exception {
    Exception(
      name: "BusyException",
      description: "A sticker pack is already being sent",
      code: "ERR_BUSY"
    )
  }

  private static func notInstalledError() -> Exception {
    Exception(
      name: "WhatsAppNotInstalledException",
      description: "WhatsApp could not be opened",
      code: "ERR_WHATSAPP_NOT_INSTALLED"
    )
  }

  private static func invalidPackError(_ reason: String) -> Exception {
    Exception(
      name: "InvalidPackException",
      description: "Invalid sticker pack: \(reason)",
      code: "ERR_INVALID_PACK"
    )
  }
}
