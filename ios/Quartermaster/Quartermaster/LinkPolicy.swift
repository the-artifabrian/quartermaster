import Foundation

/// Decides where a URL the page navigates to should open.
struct LinkPolicy {
    enum Destination: Equatable {
        /// Stays in the web view.
        case webView
        /// Another site: shown in an in-app Safari sheet.
        case safari
        /// Handed to iOS (Mail, Phone, Messages).
        case system
        /// Dropped.
        case ignore
    }

    /// The app's own host, lowercased.
    let host: String

    func destination(for url: URL) -> Destination {
        switch url.scheme?.lowercased() {
        case "http", "https":
            guard let host = url.host(), !host.isEmpty else { return .ignore }
            return isAppHost(host) ? .webView : .safari
        case "mailto", "tel", "sms":
            return .system
        case "about", "blob":
            return .webView
        default:
            return .ignore
        }
    }

    func isAppHost(_ candidate: String?) -> Bool {
        candidate?.lowercased() == host
    }

    /// Whether a WebKit security origin matches `baseURL` in scheme, host, and
    /// normalized port (`0` means the scheme's default port).
    func isAppOrigin(scheme: String, host: String, port: Int, baseURL: URL) -> Bool {
        let normalizedScheme = scheme.lowercased()
        let baseScheme = baseURL.scheme?.lowercased() ?? ""
        guard ["http", "https"].contains(normalizedScheme), normalizedScheme == baseScheme else { return false }
        guard !host.isEmpty, isAppHost(host) else { return false }
        let defaultPort = normalizedScheme == "https" ? 443 : 80
        let originPort = port == 0 ? defaultPort : port
        let basePort = baseURL.port ?? defaultPort
        return originPort == basePort
    }

    /// A page of the Web app: http(s) on the app's host.
    func isAppPage(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased()) && isAppHost(url.host())
    }
}
