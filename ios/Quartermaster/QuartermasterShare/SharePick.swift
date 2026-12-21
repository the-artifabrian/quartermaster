import Foundation

/// What one share imports when it carries more than one kind of thing.
///
/// Priority:
/// 1. A web URL attachment (Safari's page share, a site's share button),
///    except when the URL is the image itself (sharing an image from Safari
///    can attach the image's own address next to the image).
/// 2. Images (Photos, the screenshot editor).
/// 3. The first web URL found in shared text (Messages, Notes).
/// 4. Non-blank plain shared text up to `ShareStore.maxTextLength`.
enum SharePick {
    enum Choice: Equatable {
        case link(URL)
        case images
        case text(String)
        case textTooLong
    }

    static let imageExtensions: Set<String> = [
        "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "bmp", "tif", "tiff",
    ]

    /// Picks the single payload to import from what the share sheet provided.
    static func choose(
        attachedLink: URL?,
        imageCount: Int,
        linkInText: URL?,
        sharedText: String?,
        maxTextLength: Int = ShareStore.maxTextLength
    ) -> Choice? {
        if prefersImages(attachedLink: attachedLink, imageCount: imageCount) {
            return .images
        }
        if let attachedLink {
            return .link(attachedLink)
        }
        if let linkInText {
            return .link(linkInText)
        }
        guard let sharedText else { return nil }
        let trimmed = sharedText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.utf16.count > maxTextLength {
            return .textTooLong
        }
        return .text(trimmed)
    }

    /// Whether a share with this URL attachment (if any) and this many images
    /// should import the images.
    static func prefersImages(attachedLink: URL?, imageCount: Int) -> Bool {
        guard imageCount > 0 else { return false }
        guard let attachedLink else { return true }
        return looksLikeImageFile(attachedLink)
    }

    /// A URL whose path ends in an image file's extension.
    static func looksLikeImageFile(_ url: URL) -> Bool {
        imageExtensions.contains(url.pathExtension.lowercased())
    }
}
