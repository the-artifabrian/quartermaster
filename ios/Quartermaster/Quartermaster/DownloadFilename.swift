import Foundation

/// Sanitizes a server-suggested download filename so it stays a single safe
/// path component inside the download folder.
enum DownloadFilename {
    static func sanitize(_ suggested: String) -> String {
        let components = suggested
            .split(whereSeparator: { $0 == "/" || $0 == "\\" })
            .map { segment in
                String(segment.unicodeScalars.filter { scalar in
                    scalar.value >= 0x20 && scalar.value != 0x7F
                }).trimmingCharacters(in: .whitespacesAndNewlines)
            }
            .filter { !$0.isEmpty }
        guard let name = components.last, name != ".", name != ".." else {
            return "Download"
        }
        return name
    }
}
