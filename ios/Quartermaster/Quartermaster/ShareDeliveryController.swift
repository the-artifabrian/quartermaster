import Foundation
import WebKit
import os

private let log = Logger(subsystem: "app.useqm.ios", category: "shell")

/// Holds a share from the app's own Share Extension until its import page is
/// ready, and hands it over at most once.
@MainActor
final class ShareDeliveryController {
    /// A share through the app's own Share Extension, until its import page
    /// has it (`deliver`).
    private var pendingShare: ShareIntent?
    /// True from opening a share's page until a document commits: before
    /// that, `webView.url` already names the new page while the old document
    /// is still the one that would run the script.
    private var shareAwaitsDocument = false
    /// Counts incoming pages, so a delivery that answers late cannot bring
    /// back a share that a newer link replaced.
    private var incomingGeneration = 0

    /// Every incoming page replaces the pending share: one without a share
    /// (a universal link, a quick action) clears it, so it never reaches a
    /// page the user did not share into.
    func expect(_ share: ShareIntent?) {
        incomingGeneration += 1
        pendingShare = share
        shareAwaitsDocument = share != nil
    }

    func documentCommitted() {
        shareAwaitsDocument = false
    }

    /// Hands the pending share to the page once the page is its import page,
    /// whether that page loaded as a document or through the page's own
    /// navigation after a sign-in. At most once: the share is cleared before
    /// the script runs, and comes back only if the script found the wrong
    /// page and no newer link replaced it.
    func deliver(in webView: WKWebView, links: LinkPolicy, baseURL: URL) {
        guard let intent = pendingShare, !shareAwaitsDocument else { return }
        if intent.isExpired() {
            pendingShare = nil
            return
        }
        guard let page = webView.url, intent.matches(page, links: links) else { return }
        pendingShare = nil
        let generation = incomingGeneration
        webView.callAsyncJavaScript(
            intent.script, arguments: intent.arguments(baseURL: baseURL),
            in: nil, in: .page
        ) { [weak self] result in
            guard let self else { return }
            if case .success(let handed) = result, handed as? Bool == true {
                log.info("Share handed to the import page")
                return
            }
            if generation == self.incomingGeneration, self.pendingShare == nil {
                self.pendingShare = intent
            }
        }
    }
}
