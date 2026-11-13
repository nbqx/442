// Prints, from outside the app, the presentation options the active app has put into effect and
// the main screen's visible frame, as one JSON line.
import AppKit

let options = NSApplication.shared.currentSystemPresentationOptions
let names: [(NSApplication.PresentationOptions, String)] = [
  (.autoHideDock, "autoHideDock"), (.hideDock, "hideDock"), (.autoHideMenuBar, "autoHideMenuBar"),
  (.hideMenuBar, "hideMenuBar"), (.fullScreen, "fullScreen"),
]
let screen = NSScreen.main
let frame = screen.map { [$0.frame.origin.x, $0.frame.origin.y, $0.frame.width, $0.frame.height] } ?? []
let visible = screen.map { [$0.visibleFrame.origin.x, $0.visibleFrame.origin.y, $0.visibleFrame.width, $0.visibleFrame.height] } ?? []
let active = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
let line: [String: Any] = [
  "systemPresentation": names.filter { options.contains($0.0) }.map { $0.1 },
  "frontmostPid": active,
  "screenFrame": frame,
  "visibleFrame": visible,
]
let data = try JSONSerialization.data(withJSONObject: line)
print(String(decoding: data, as: UTF8.self))
