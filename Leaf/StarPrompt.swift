import SwiftUI

/// 一次性的 GitHub Star 提示：读到第 5 本、且不是第一次用的那天，在书页底部出一条，出过就再也不出。
/// 只记开书次数和第一次开书的日期，不记开的是哪本书
@MainActor
enum StarPrompt {
    static let repoURL = URL(string: "https://github.com/chengffei/leaf")!
    static let threshold = 5
    private static let countKey = "bookOpenCount"
    private static let firstDayKey = "firstBookOpenDay"
    private static let shownKey = "starPromptShown"
    private static var defaults: UserDefaults { .standard }

    private static func day(_ date: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// 每开一本书记一次；提示出过之后不再计数
    static func noteBookOpened(on date: Date = Date()) {
        guard !defaults.bool(forKey: shownKey) else { return }
        defaults.set(defaults.integer(forKey: countKey) + 1, forKey: countKey)
        if defaults.string(forKey: firstDayKey) == nil { defaults.set(day(date), forKey: firstDayKey) }
    }

    /// 够 5 本，而且今天不是第一次开书那天（当天连开 5 本的多半是在试用，还谈不上喜不喜欢）
    static func isDue(on date: Date = Date()) -> Bool {
        #if DEBUG
        if defaults.bool(forKey: "LeafForceStarPrompt") { return true } // 看样子用，不走计数
        #endif
        guard !defaults.bool(forKey: shownKey), defaults.integer(forKey: countKey) >= threshold,
              let first = defaults.string(forKey: firstDayKey) else { return false }
        return first != day(date)
    }

    /// 一出现就记下：之后不管点了哪个按钮、还是直接关了窗口，都不再出
    static func markShown() { defaults.set(true, forKey: shownKey) }

    /// 提示条和「Leaf」菜单里的那一项都走这里；自己去点过星的也不必再提示
    static func openRepository() {
        markShown()
        NSWorkspace.shared.open(repoURL)
    }
}

/// 书页底部的一条轻提示，和「设为默认阅读器」那条同一个样子
struct StarPromptBar: View {
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text("Enjoying Leaf? A star on GitHub helps other readers find it.")
                .font(.callout)
            Button("No Thanks", action: dismiss)
                .controlSize(.small)
            Button("Star on GitHub") {
                dismiss()
                StarPrompt.openRepository()
            }
            .controlSize(.small)
            .buttonStyle(.borderedProminent)
        }
        .padding(.leading, 18).padding(.trailing, 10).padding(.vertical, 10)
        .background(.regularMaterial, in: Capsule())
        .shadow(color: .black.opacity(0.15), radius: 16, y: 4)
        .padding(.bottom, 44)
    }
}
