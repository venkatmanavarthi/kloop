import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        KrackLoopViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

// Registers the app's own plugin (it lives in the app, not in a package Capacitor discovers) and
// keeps the status bar light on the app's dark background.
class KrackLoopViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(KrackLoopNative())
        // The page draws its own dark background edge to edge; no white flash behind it.
        webView?.isOpaque = false
        webView?.backgroundColor = .clear
        webView?.scrollView.backgroundColor = .clear
        // Pages scroll inside the app; the whole web view bouncing looks like a website.
        webView?.scrollView.bounces = false
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}
