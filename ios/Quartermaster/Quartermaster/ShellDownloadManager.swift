import UIKit
import WebKit
import os

private let log = Logger(subsystem: "app.useqm.ios", category: "shell")

/// Handles `WKDownload` destinations, cleanup, and presenting the share sheet
/// when a download finishes.
@MainActor
final class ShellDownloadManager: NSObject, WKDownloadDelegate {
    private weak var presenter: UIViewController?
    private let canPresent: () -> Bool
    /// The per-download folder and target file for each running download.
    private var downloadFiles: [ObjectIdentifier: (folder: URL, file: URL)] = [:]

    init(presenter: UIViewController, canPresent: @escaping () -> Bool) {
        self.presenter = presenter
        self.canPresent = canPresent
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping @MainActor (URL?) -> Void
    ) {
        // A folder per download, so two files with the same name don't clash.
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appending(path: "Downloads/\(UUID().uuidString)", directoryHint: .isDirectory)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            log.error("Download folder failed: \((error as NSError).domain, privacy: .public) \((error as NSError).code)")
            return completionHandler(nil)
        }
        let file = folder.appending(path: DownloadFilename.sanitize(suggestedFilename))
        downloadFiles[ObjectIdentifier(download)] = (folder: folder, file: file)
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let entry = downloadFiles.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let folder = entry.folder
        guard let presenter, canPresent() else {
            log.error("Download finished while another sheet was showing")
            try? FileManager.default.removeItem(at: folder)
            return
        }
        let share = UIActivityViewController(activityItems: [entry.file], applicationActivities: nil)
        if let popover = share.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        share.completionWithItemsHandler = { _, _, _, _ in
            try? FileManager.default.removeItem(at: folder)
        }
        presenter.present(share, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        log.error("Download failed: \((error as NSError).domain, privacy: .public) \((error as NSError).code)")
        if let entry = downloadFiles.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: entry.folder)
        }
    }
}
