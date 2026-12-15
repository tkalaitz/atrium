// Atrium for Mac: a small native window around the local Atrium server
// (http://localhost:3333, or the PORT from .env, baked in at build time). The
// server runs as a login item; this app is only the window. Build with
// ./scripts/build-mac-app.sh.

import AppKit
import WebKit

let atriumPort: String = {
  if let p = Bundle.main.object(forInfoDictionaryKey: "AtriumPort") as? String, Int(p) != nil { return p }
  return "3333"
}()
let atriumURL = URL(string: "http://localhost:\(atriumPort)/")!

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
  var window: NSWindow!
  var webView: WKWebView!
  var retryTimer: Timer?

  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()

    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.setValue(false, forKey: "drawsBackground")
    let savedZoom = UserDefaults.standard.double(forKey: "AtriumPageZoom")
    if savedZoom > 0 { webView.pageZoom = CGFloat(savedZoom) }

    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: false
    )
    window.title = "Atrium"
    window.backgroundColor = NSColor(red: 0.094, green: 0.094, blue: 0.106, alpha: 1)
    window.minSize = NSSize(width: 720, height: 480)
    window.contentView = webView
    window.setFrameAutosaveName("AtriumMainWindow")
    if !window.setFrameUsingName("AtriumMainWindow") { window.center() }
    window.makeKeyAndOrderFront(nil)

    load()
    NSApp.activate(ignoringOtherApps: true)
  }

  func load() {
    webView.load(URLRequest(url: atriumURL, cachePolicy: .reloadIgnoringLocalCacheData))
  }

  // Server not up yet (e.g. right after login): show a note and retry.
  func showWaiting() {
    let html = """
    <html><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
    background:#18181b;color:#a1a1aa;font:14px -apple-system,system-ui">
    <div style="text-align:center"><div style="color:#fafafa;font-size:16px;margin-bottom:6px">Starting Atrium…</div>
    Waiting for the Atrium server on localhost:\(atriumPort).</div></body></html>
    """
    webView.loadHTMLString(html, baseURL: nil)
    retryTimer?.invalidate()
    retryTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: false) { [weak self] _ in
      self?.load()
    }
  }

  // A navigation cut short by another one (fast reloads, in-page links) isn't
  // the server being down: only show the waiting screen for real failures.
  private func isCancelled(_ error: Error) -> Bool {
    let e = error as NSError
    return e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if !isCancelled(error) { showWaiting() }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if !isCancelled(error) { showWaiting() }
  }

  // Links that leave Atrium open in the default browser.
  func webView(
    _ webView: WKWebView,
    decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if let url = action.request.url,
       let host = url.host,
       host != "localhost", host != "127.0.0.1",
       action.navigationType == .linkActivated {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  // target="_blank" links
  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = action.request.url { NSWorkspace.shared.open(url) }
    return nil
  }

  // window.confirm() / alert() used by the page
  func webView(
    _ webView: WKWebView,
    runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    completionHandler(alert.runModal() == .alertFirstButtonReturn)
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping () -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = message
    alert.runModal()
    completionHandler()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { window.makeKeyAndOrderFront(nil) }
    return true
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  @objc func reloadPage(_ sender: Any?) { load() }

  @objc func zoomIn(_ sender: Any?) { setZoom(webView.pageZoom + 0.1) }
  @objc func zoomOut(_ sender: Any?) { setZoom(webView.pageZoom - 0.1) }
  @objc func actualSize(_ sender: Any?) { setZoom(1) }

  private func setZoom(_ z: CGFloat) {
    webView.pageZoom = min(3, max(0.5, (z * 10).rounded() / 10))
    UserDefaults.standard.set(Double(webView.pageZoom), forKey: "AtriumPageZoom")
  }

  // Standard menus so Cmd+C/V/Z/A/Q/W/R work inside the web view.
  func buildMenu() {
    let main = NSMenu()

    let appItem = NSMenuItem()
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "About Atrium", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Hide Atrium", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Quit Atrium", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    main.addItem(appItem)

    let editItem = NSMenuItem()
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    edit.addItem(.separator())
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editItem.submenu = edit
    main.addItem(editItem)

    let viewItem = NSMenuItem()
    let view = NSMenu(title: "View")
    view.addItem(withTitle: "Reload", action: #selector(reloadPage(_:)), keyEquivalent: "r")
    view.addItem(.separator())
    view.addItem(withTitle: "Actual Size", action: #selector(actualSize(_:)), keyEquivalent: "0")
    view.addItem(withTitle: "Zoom In", action: #selector(zoomIn(_:)), keyEquivalent: "=")
    view.addItem(withTitle: "Zoom Out", action: #selector(zoomOut(_:)), keyEquivalent: "-")
    view.addItem(.separator())
    view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
      .keyEquivalentModifierMask = [.command, .control]
    viewItem.submenu = view
    main.addItem(viewItem)

    let windowItem = NSMenuItem()
    let windowMenu = NSMenu(title: "Window")
    windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
    windowItem.submenu = windowMenu
    main.addItem(windowItem)
    NSApp.windowsMenu = windowMenu

    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
