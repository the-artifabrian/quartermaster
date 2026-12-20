import SwiftUI

@main
struct QuartermasterApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var theme = PageTheme()
    /// For `window.__qmShell`, which reports launch timing to the page.
    private let initAt = LaunchTiming.appInit()

    var body: some Scene {
        WindowGroup {
            // The web view handles the keyboard and safe areas itself, the way
            // Safari does, so SwiftUI must not resize it.
            ShellView(config: Shell.config, inbox: Shell.inbox, theme: theme, initAt: initAt)
                .ignoresSafeArea()
                .background(Color("LaunchBackground"))
                // The page draws under the status bar, so the bar follows the
                // page's theme rather than the system's.
                .preferredColorScheme(theme.colorScheme)
                // quartermaster://import from the Share Extension.
                .onOpenURL { url in
                    let baseURL = Shell.config.baseURL
                    switch IncomingURL.destination(for: url, baseURL: baseURL) {
                    case .page(let page):
                        Shell.inbox.deliver(page)
                    case .share(let nonce):
                        let lookup = ShareStore.inAppGroup()?.take(nonce) ?? .missing
                        let opened = IncomingURL.sharedImport(lookup, baseURL: baseURL)
                        Shell.inbox.deliver(opened.page, share: opened.intent)
                    case nil:
                        break
                    }
                }
                // Universal links: a tapped useqm.app link opens here.
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL,
                       case .page(let page) = IncomingURL.destination(for: url, baseURL: Shell.config.baseURL) {
                        Shell.inbox.deliver(page)
                    }
                }
        }
    }
}

/// What the scene and the UIKit delegates share. SwiftUI creates the
/// delegates itself, so they reach these here rather than being handed them.
enum Shell {
    static let config = ShellConfig.load()
    @MainActor static let inbox = PageInbox()
}

/// Passes pages from incoming links and quick actions to the shell. A link
/// that launched the app can arrive before the shell's view has loaded, so the
/// inbox holds it until the shell attaches. A page opened for a share through
/// the app's own Share Extension comes with its `ShareIntent`.
@MainActor
final class PageInbox {
    typealias Handler = (URL, ShareIntent?) -> Void

    private var pending: (page: URL, share: ShareIntent?)?
    private var handler: Handler?

    func deliver(_ page: URL, share: ShareIntent? = nil) {
        if let handler {
            handler(page, share)
        } else {
            pending = (page, share)
        }
    }

    /// Starts handing pages to `handler`, and returns the one that arrived
    /// first, if any.
    func attach(_ handler: @escaping Handler) -> (page: URL, share: ShareIntent?)? {
        self.handler = handler
        defer { pending = nil }
        return pending
    }
}
