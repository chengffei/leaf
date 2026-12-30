import Foundation
import UniformTypeIdentifiers
import WebKit

/// `leaf://app/…` 读 bundle 里的 Web 目录，`leaf://app/book`（可带扩展名，如 `book.cbz`）给出当前这本书的字节（同源，fetch 才不被拦）。
@MainActor
final class BookSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "leaf"

    /// 书页 iframe 是页面自己建的 blob，会继承这份策略：书里的脚本、事件属性一律不执行，
    /// 图片、样式、字体、音视频只能来自书本身（blob、data）和 Leaf 自带的文件，不联网
    static let contentSecurityPolicy = [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self' blob: 'unsafe-inline'",
        "img-src 'self' blob: data:",
        "font-src 'self' blob: data:",
        "media-src 'self' blob: data:",
        "connect-src 'self' blob: data:",
        "frame-src blob: http: https: mailto:", // 外部地址由 decidePolicyFor 取消或交给浏览器；这里挡掉的话，SVG 里的网页链接就点不开了
        "object-src blob:",
        "form-action 'none'",
    ].joined(separator: "; ")

    private let book: Data
    private let webRoot = Bundle.main.resourceURL!.appendingPathComponent("Web", isDirectory: true)

    init(book: Data) {
        self.book = book
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let body: Data?
        let mime: String
        if url.path == "/book" || url.path.hasPrefix("/book.") {
            body = book
            mime = "application/octet-stream"
        } else {
            let file = webRoot.appendingPathComponent(String(url.path.dropFirst())).standardizedFileURL
            body = file.path.hasPrefix(webRoot.path) ? try? Data(contentsOf: file) : nil
            mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
        guard let body else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let response = HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": mime, "Content-Length": "\(body.count)",
                "Content-Security-Policy": Self.contentSecurityPolicy,
                "X-Content-Type-Options": "nosniff", // 书的字节和页面同源，别让它被当成脚本引用
            ]
        )!
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
