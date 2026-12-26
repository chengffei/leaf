import AppKit

/// 手动检查更新：只有点了「检查更新…」才联网，不在后台查，不下载，有新版就打开发布页。
/// 同时问两处取较新的：github.com 在有些网络下慢或连不上，jsDelivr 有缓存、可能晚一点
@MainActor
enum UpdateChecker {
    private nonisolated static let releases = URL(string: "https://github.com/chengffei/leaf/releases/latest")!
    private nonisolated static let mirror = URL(string: "https://data.jsdelivr.com/v1/packages/gh/chengffei/leaf/resolved")!
    private static var isChecking = false

    static func check() {
        guard !isChecking else { return }
        isChecking = true
        Task {
            async let first = fromGitHub()
            async let second = fromMirror()
            let latest = [await first, await second].compactMap(\.self).max { isNewer($1, than: $0) }
            isChecking = false
            present(latest)
        }
    }

    /// 发布页会跳到 …/releases/tag/vX.Y.Z，从网址里取版本号（不用 API，匿名每小时只有 60 次）
    private nonisolated static func fromGitHub() async -> String? {
        var request = request(releases)
        request.httpMethod = "HEAD"
        guard let (_, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, let url = response.url,
              url.deletingLastPathComponent().lastPathComponent == "tag" else { return nil }
        return version(url.lastPathComponent)
    }

    private nonisolated static func fromMirror() async -> String? {
        struct Payload: Decodable { let version: String? }
        guard let (data, _) = try? await URLSession.shared.data(for: request(mirror)),
              let payload = try? JSONDecoder().decode(Payload.self, from: data) else { return nil }
        return payload.version.flatMap(version)
    }

    private nonisolated static func request(_ url: URL) -> URLRequest {
        URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
    }

    /// 只认 X.Y.Z，后面要拼进网址
    nonisolated static func version(_ tag: String) -> String? {
        let v = tag.hasPrefix("v") ? String(tag.dropFirst()) : tag
        return v.wholeMatch(of: /[0-9]+(\.[0-9]+)*/) == nil ? nil : v
    }

    nonisolated static func isNewer(_ a: String, than b: String) -> Bool {
        a.compare(b, options: .numeric) == .orderedDescending
    }

    private static func present(_ latest: String?) {
        let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        let alert = NSAlert()
        guard let latest else {
            alert.messageText = String(localized: "Couldn’t check for updates")
            alert.informativeText = String(localized: "Check your internet connection and try again.")
            alert.runModal()
            return
        }
        guard isNewer(latest, than: current) else {
            alert.messageText = String(localized: "Leaf is up to date")
            alert.informativeText = String(localized: "You have version \(current).")
            alert.runModal()
            return
        }
        alert.messageText = String(localized: "Leaf \(latest) is available")
        alert.informativeText = String(localized: "You have version \(current).")
        alert.addButton(withTitle: String(localized: "View Release"))
        alert.addButton(withTitle: String(localized: "Cancel"))
        if alert.runModal() == .alertFirstButtonReturn {
            NSWorkspace.shared.open(URL(string: "https://github.com/chengffei/leaf/releases/tag/v\(latest)")!)
        }
    }
}
