import UIKit
import os

private let log = Logger(subsystem: "app.useqm.ios", category: "shell")

/// The system launch screen (Info.plist `UILaunchScreen`: the launch colour
/// with the logo in the middle), drawn again over the web view until the page
/// paints.
@MainActor
final class LaunchScreenOverlay {
    /// How long the launch screen may cover a page that never reports a frame:
    /// an older Web build, or a document that is not the app.
    static let limit: TimeInterval = 4
    /// Delay after document load before lifting the launch screen when the page
    /// does not report its frame.
    static let postLoadDelay: TimeInterval = 0.25

    private var screen: UIView?
    private var timeout: DispatchWorkItem?
    private var loadedTimer: DispatchWorkItem?

    func show(in view: UIView) {
        guard screen == nil else { return }
        // Constraints, not frames: the view has no size yet when the first
        // page starts.
        let screen = UIView()
        screen.translatesAutoresizingMaskIntoConstraints = false
        screen.backgroundColor = UIColor(named: "LaunchBackground")
        // Swallows taps: the page under it is not there yet.
        screen.isUserInteractionEnabled = true
        let logo = UIImageView(image: UIImage(named: "LaunchLogo"))
        logo.translatesAutoresizingMaskIntoConstraints = false
        logo.isAccessibilityElement = false
        screen.addSubview(logo)
        view.addSubview(screen)
        NSLayoutConstraint.activate([
            screen.topAnchor.constraint(equalTo: view.topAnchor),
            screen.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            screen.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            screen.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            // Where the system launch screen puts its image: the middle of
            // the screen, not of the safe area.
            logo.centerXAnchor.constraint(equalTo: screen.centerXAnchor),
            logo.centerYAnchor.constraint(equalTo: screen.centerYAnchor),
        ])
        self.screen = screen
        let timeout = DispatchWorkItem { [weak self] in
            self?.dismiss(animated: true, reason: "timeout")
        }
        self.timeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.limit, execute: timeout)
        log.info("Launch screen shown")
    }

    func schedulePostLoadDismiss() {
        guard screen != nil else { return }
        loadedTimer?.cancel()
        let timer = DispatchWorkItem { [weak self] in
            self?.dismiss(animated: true, reason: "loaded")
        }
        loadedTimer = timer
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.postLoadDelay, execute: timer)
    }

    func dismiss(animated: Bool, reason: StaticString) {
        guard let screen else { return }
        self.screen = nil
        timeout?.cancel()
        timeout = nil
        loadedTimer?.cancel()
        loadedTimer = nil
        log.info("Launch screen lifted: \(reason, privacy: .public)")
        guard animated else {
            screen.removeFromSuperview()
            return
        }
        UIView.animate(withDuration: 0.2, delay: 0, options: [.curveEaseOut]) {
            screen.alpha = 0
        } completion: { _ in
            screen.removeFromSuperview()
        }
    }
}
