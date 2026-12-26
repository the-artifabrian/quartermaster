import SwiftUI
import WidgetKit

@main
struct QuartermasterWidgetsBundle: WidgetBundle {
    var body: some Widget {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            CookingTimerLiveActivity()
        }
        #endif
    }
}
