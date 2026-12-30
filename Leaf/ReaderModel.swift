import Observation
import OSLog
import SwiftUI
import UniformTypeIdentifiers
import WebKit

enum PanelTab: String, CaseIterable, Identifiable {
    case toc, search, notes
    var id: String { rawValue }
    var label: String {
        switch self {
        case .toc: String(localized: "Contents")
        case .search: String(localized: "Find")
        case .notes: String(localized: "Notes")
        }
    }
}

struct SearchHit: Identifiable, Hashable {
    let id: Int
    let cfi: String
    let label: String // 所在章节
    let pre: String
    let match: String
    let post: String
}

struct TOCEntry: Identifiable, Hashable {
    let id: Int
    let label: String
    let href: String
    let depth: Int
    var parent: Int? = nil
    var hasChildren = false
}

/// 一个窗口一份：目录、当前章节、侧栏开关，以及回调 JS 的入口。
@MainActor @Observable
final class ReaderModel {
    private(set) var toc: [TOCEntry] = []
    /// 展开着的目录项。目录短就全部展开；长（多本合集等）就只展开当前在读的那一支
    var expanded: Set<TOCEntry.ID> = []
    var currentHref: String?
    /// 浮动面板开关（目录或查找）。告诉 JS：面板开着时点正文只收面板，不翻页
    var showsTOC = false {
        didSet { if showsTOC != oldValue { call("leaf.setPanelOpen(\(showsTOC))") } }
    }
    var panelTab: PanelTab = .toc
    var searchQuery = ""
    var searchHits: [SearchHit] = []
    var searchIndex = -1
    /// 命中太多，只列了前面一部分（EPUB、PDF 都是 500 处）
    var searchTruncated = false
    var searchStatus = "idle" // idle / searching / done，由 JS 回报
    var title = ""
    var author = ""
    /// 元数据里的简介，去掉了 HTML 标签；没有就空
    var description = ""
    /// 内容哈希，标注文件按它存
    @ObservationIgnored var bookID = ""
    /// 高亮、笔记、书签，按在书里的先后排（JS 回报时已排好）
    private(set) var annotations: [Annotation] = []
    /// 当前页上有书签：工具栏与菜单据此显示「移除书签」
    var isBookmarked = false
    var canGoBack = false
    var canGoForward = false
    /// 朗读状态，页面说了算（leaf.readAloud），这里只照着换按钮和菜单的字
    private(set) var speechState = ReadAloud.State.stopped
    @ObservationIgnored private lazy var readAloud: ReadAloud = {
        let speaker = ReadAloud()
        speaker.onStart = { [weak self] id in self?.speechCallback("didStart", id) }
        speaker.onFinish = { [weak self] id in self?.speechCallback("didFinish", id) }
        return speaker
    }()
    var hoversTop = false // 鼠标在窗口顶部，用来浮现红绿灯与工具栏
    var showsTypography = false // 工具栏 Aa 弹层
    @ObservationIgnored weak var webView: WKWebView?
    /// PDF 窗口才有；有它时翻页、目录、查找都交给 PDFKit，不调 JS
    @ObservationIgnored var pdf: PDFController? { didSet { isPDF = pdf != nil } }
    private(set) var isPDF = false
    /// PDFKit 打不开这个文件（损坏、截断）
    var pdfUnreadable = false
    /// PDF 的「第几页 / 共几页」，显示在右下角
    var pageLabel = ""
    /// PDF 缩放：相对「适合宽度」的百分比，只管这个窗口，不影响 EPUB 字号
    var pdfZoom = 100
    var canZoomIn: Bool { isPDF ? pdfZoom < PDFController.zoomRange.upperBound : ReaderSettings.shared.canZoomIn }
    var canZoomOut: Bool { isPDF ? pdfZoom > PDFController.zoomRange.lowerBound : ReaderSettings.shared.canZoomOut }
    func zoomIn() {
        if isPDF { pdfZoom = min(pdfZoom + PDFController.zoomStep, PDFController.zoomRange.upperBound) }
        else { ReaderSettings.shared.zoomIn() }
    }
    func zoomOut() {
        if isPDF { pdfZoom = max(pdfZoom - PDFController.zoomStep, PDFController.zoomRange.lowerBound) }
        else { ReaderSettings.shared.zoomOut() }
    }
    func resetZoom() { if isPDF { pdfZoom = 100 } else { ReaderSettings.shared.resetZoom() } }
    /// 打开「设置」窗口：SwiftUI 的 openSettings 只能从环境里取，由 BookWindow 塞进来给右键菜单用
    @ObservationIgnored var openSettings: @MainActor () -> Void = {}

    /// href → 目录项；合集目录上千条，每次翻页、每次重绘都线性找一遍太浪费
    @ObservationIgnored private var tocIndex: [String: TOCEntry.ID] = [:]

    var currentID: TOCEntry.ID? {
        guard let currentHref else { return nil }
        return tocIndex[currentHref]
    }

    static let collapseThreshold = 50

    /// JS 回传的是压平的目录（按深度缩进），这里补上父子关系
    func setTOC(_ entries: [TOCEntry]) {
        var result = entries
        var stack: [Int] = [] // 当前路径上各层的祖先
        for i in result.indices {
            while let last = stack.last, result[last].depth >= result[i].depth { stack.removeLast() }
            if let parent = stack.last {
                result[i].parent = parent
                result[parent].hasChildren = true
            }
            stack.append(i)
        }
        tocIndex = [:]
        for entry in result where tocIndex[entry.href] == nil { tocIndex[entry.href] = entry.id } // 同一 href 取第一条，和原来的 first 一致
        toc = result
        expanded = result.count > Self.collapseThreshold
            ? [] : Set(result.filter(\.hasChildren).map(\.id))
        revealCurrent()
    }

    /// 有没有层级：完全扁平的目录不给三角留位置
    var isNested: Bool { toc.contains(where: \.hasChildren) }

    /// 侧栏里看得见的条目：祖先全部展开的才显示
    var visibleTOC: [TOCEntry] {
        toc.filter { isVisible($0.id) }
    }

    private func isVisible(_ id: TOCEntry.ID) -> Bool {
        var parent = toc[id].parent
        while let p = parent {
            if !expanded.contains(p) { return false }
            parent = toc[p].parent
        }
        return true
    }

    /// 当前章节被收在折叠里时，高亮它最近的可见祖先（不强行展开，免得和手动收起打架）
    var visibleCurrentID: TOCEntry.ID? {
        var id = currentID
        while let i = id, !isVisible(i) { id = toc[i].parent }
        return id
    }

    /// 展开到当前章节：打开侧栏、载入目录时用
    func revealCurrent() {
        var parent = currentID.flatMap { toc[$0].parent }
        while let p = parent {
            expanded.insert(p)
            parent = toc[p].parent
        }
    }

    func toggle(_ id: TOCEntry.ID) {
        if expanded.contains(id) { expanded.remove(id) } else { expanded.insert(id) }
    }

    func goTo(_ entry: TOCEntry) {
        if let pdf { pdf.goTo(entry); return }
        guard let webView,
              let arg = try? JSONEncoder().encode(entry.href),
              let json = String(data: arg, encoding: .utf8) else { return }
        webView.evaluateJavaScript("leaf.goTo(\(json))", completionHandler: nil)
        webView.window?.makeFirstResponder(webView) // 跳完继续用键盘翻页
    }

    func goBack() { if let pdf { pdf.goBack() } else { call("leaf.back()") } }
    func goForward() { if let pdf { pdf.goForward() } else { call("leaf.forward()") } }
    func previousPage() { if let pdf { pdf.previousPage() } else { call("leaf.prev()") } }
    func nextPage() { if let pdf { pdf.nextPage() } else { call("leaf.next()") } }
    /// ⌘F：打开面板的查找页；查找框的聚焦由面板自己处理
    func find() {
        panelTab = .search
        showsTOC = true
    }
    func toggleTOC() {
        if showsTOC && panelTab == .toc { showsTOC = false } else { panelTab = .toc; showsTOC = true }
    }
    func search(_ query: String) {
        searchQuery = query
        if let pdf { pdf.search(query); return }
        guard let arg = try? JSONEncoder().encode(query), let json = String(data: arg, encoding: .utf8) else { return }
        call("leaf.search(\(json))")
    }
    func findNext() { if let pdf { pdf.findNext(1) } else { call("leaf.findNext(1)") } }
    func findPrevious() { if let pdf { pdf.findNext(-1) } else { call("leaf.findNext(-1)") } }
    func goToHit(_ index: Int) { if let pdf { pdf.goToHit(index) } else { call("leaf.goToResult(\(index))") } }
    /// ⌘L：EPUB 由页面弹跳转小条；PDF 弹原生对话框输页码
    func goToPrompt() { if isPDF { showsPageJump = true } else { call("leaf.goToPrompt()") } }
    var showsPageJump = false
    var pageCount: Int { pdf?.pageCount ?? 0 }
    func goToPage(_ text: String) {
        guard let n = Int(text.trimmingCharacters(in: .whitespaces)) else { return }
        pdf?.goToPage(n - 1)
    }

    // MARK: 标注

    /// 开书时从磁盘读，推给页面画出来
    func loadAnnotations() {
        saveNow()
        if let twin = twins.first {
            // 同一内容的另一份副本开着：它内存里的就是最新的
            (annotations, canSaveAnnotations, saveFailed) = (twin.annotations, twin.canSaveAnnotations, twin.saveFailed)
        // 换排版方向会重开页面、再走到这里：磁盘上不是最新的（存失败过、或不许存）就用内存里的
        } else if canSaveAnnotations && !saveFailed {
            switch AnnotationStore.load(bookID) {
            case .ok(let items): annotations = items
            case .recovered(let items, let backup):
                annotations = items
                warn(String(localized: "Some notes and highlights couldn’t be read"),
                     String(localized: "Leaf recovered what it could and kept the original file."), reveal: backup)
            case .unreadable(let file):
                canSaveAnnotations = false
                warn(String(localized: "Notes and highlights couldn’t be read"),
                     String(localized: "Leaf left the file as it is. New notes in this book won’t be saved."), reveal: file)
            }
        }
        Self.open.add(self)
        pushAnnotations()
    }

    /// 载入过标注的窗口。同一内容的两个副本（哈希相同）各开一窗时，标注随时互相同步，谁存盘都不会盖掉对方的
    private static let open = NSHashTable<ReaderModel>.weakObjects()
    private var twins: [ReaderModel] { Self.open.allObjects.filter { $0 !== self && $0.bookID == bookID } }

    /// 标注文件读不出来时为 false：一存就会盖掉原文件。标注页顶上据此常驻一行说明
    private(set) var canSaveAnnotations = true
    /// 上次没存上：只提示一次，存上了再重新计
    @ObservationIgnored private var saveFailed = false

    private func warn(_ title: String, _ message: String, reveal: URL? = nil) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = title
        alert.informativeText = message
        if let reveal {
            alert.addButton(withTitle: String(localized: "OK"))
            alert.addButton(withTitle: String(localized: "Show in Finder"))
            let show = { (response: NSApplication.ModalResponse) in
                if response == .alertSecondButtonReturn { NSWorkspace.shared.activateFileViewerSelecting([reveal]) }
            }
            if let window = webView?.window { alert.beginSheetModal(for: window, completionHandler: show) } else { show(alert.runModal()) }
        } else if let window = webView?.window { alert.beginSheetModal(for: window) } else { alert.runModal() }
    }

    /// TXT 的分章规则改过，标注按原文重新找到了位置（relocate.js）
    func relocate(_ items: [[String: Any]]) {
        for item in items {
            guard let id = (item["id"] as? String).flatMap(UUID.init(uuidString:)), let cfi = item["cfi"] as? String,
                  let i = annotations.firstIndex(where: { $0.id == id }) else { continue }
            annotations[i].cfi = cfi
            annotations[i].chapter = item["chapter"] as? String ?? annotations[i].chapter
        }
        sortAndSave()
    }

    private func pushAnnotations() {
        guard let json = encode(annotations) else { return }
        call("leaf.setAnnotations(\(json))")
    }

    /// 页面新建了高亮或书签（JS 已算好 CFI、原文、章节、位置号）
    func add(_ annotation: Annotation) {
        annotations.append(annotation)
        sortAndSave()
    }

    func update(_ annotation: Annotation) {
        guard let i = annotations.firstIndex(where: { $0.id == annotation.id }) else { return }
        annotations[i] = annotation
        for twin in twins { twin.annotations = annotations }
        // 笔记每敲一个字都发来一次：内存立刻更新，停下 400 毫秒再写盘
        pendingSave?.cancel()
        pendingSave = Task {
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { sortAndSave() }
        }
    }

    @ObservationIgnored private var pendingSave: Task<Void, Never>?

    /// 还没写盘的笔记立刻写：关窗、退出、重开页面前
    func saveNow() { if pendingSave != nil { sortAndSave() } }
    static func saveAll() { open.allObjects.forEach { $0.saveNow() } }

    /// 窗口关了
    func closed() {
        saveNow()
        Self.open.remove(self)
    }

    /// 页面自己删掉了（卡片上的「删除」、再按 ⌘D）：只更新内存和磁盘
    func removed(_ id: UUID) {
        annotations.removeAll { $0.id == id }
        sortAndSave()
    }

    func remove(_ annotation: Annotation) {
        annotations.removeAll { $0.id == annotation.id }
        sortAndSave()
        guard let json = encode(annotation.id.uuidString) else { return }
        call("leaf.removeAnnotation(\(json))")
    }

    /// 页面按书内顺序回报：JS 比较 CFI 比 Swift 方便
    func setOrder(_ ids: [String]) {
        // 标注文件手工合并过会有重复的 id，取第一个
        let rank = Dictionary(ids.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        annotations.sort { (rank[$0.id.uuidString] ?? .max) < (rank[$1.id.uuidString] ?? .max) }
        sortAndSave()
    }

    private func sortAndSave() {
        pendingSave?.cancel()
        pendingSave = nil
        for twin in twins {
            twin.annotations = annotations
            twin.pushAnnotations()
        }
        guard canSaveAnnotations else { return }
        do {
            try AnnotationStore.save(annotations, for: bookID)
            saveFailed = false
        } catch {
            if !saveFailed { warn(String(localized: "Notes and highlights couldn’t be saved"), error.localizedDescription) }
            saveFailed = true
        }
    }

    /// 导出：Markdown 或 Kindle 的 My Clippings，走系统存储面板
    func export(clippings: Bool) {
        let panel = NSSavePanel()
        let base = title.isEmpty ? String(localized: "Notes") : title
        panel.nameFieldStringValue = clippings ? "My Clippings.txt" : "\(base).md"
        panel.allowedContentTypes = [clippings ? .plainText : .init(filenameExtension: "md") ?? .plainText]
        panel.canCreateDirectories = true
        guard let window = webView?.window else { return }
        panel.beginSheetModal(for: window) { [self] response in
            guard response == .OK, let url = panel.url else { return }
            let text = clippings
                ? AnnotationExport.clippings(annotations, title: title, author: author)
                : AnnotationExport.markdown(annotations, title: title, author: author)
            do { try text.write(to: url, atomically: true, encoding: .utf8) }
            catch { NSAlert(error: error).runModal() }
        }
    }

    /// 设置里删光了：清内存并让页面擦掉
    func annotationsDeleted() {
        pendingSave?.cancel()
        pendingSave = nil
        annotations = []
        // 文件已经删了，读不出来的那份也不在了，可以重新存
        canSaveAnnotations = true
        saveFailed = false
        pushAnnotations()
    }

    func goTo(_ annotation: Annotation) {
        guard let json = encode(annotation.cfi) else { return }
        call("leaf.showAnnotation(\(json))")
        // 面板里的列表点过之后还握着键盘焦点，面板收起后再把焦点还给书页，方向键才能翻页
        DispatchQueue.main.async { [weak self] in self?.webView?.window?.makeFirstResponder(self?.webView) }
    }

    /// ⌘D：当页有书签就移除，没有就加
    func toggleBookmark() { if !isPDF { call("leaf.toggleBookmark()") } }

    /// ⌃⌘D 或选区小条上的「查词」：让页面回报选中的词和位置，再弹系统词典
    func lookUp() { if !isPDF { call("leaf.lookUpSelection()") } }

    // MARK: 朗读

    /// 没在念就从当前页开始，在念就暂停，暂停着就继续
    func toggleReadAloud() { if !isPDF { call("leaf.readAloud.toggle()") } }
    func stopReadAloud() { if !isPDF { call("leaf.readAloud.stop()") } }

    /// id 是页面给的，编码后再拼进脚本
    private func speechCallback(_ name: String, _ id: String) {
        guard let json = encode(id) else { return }
        call("leaf.readAloud.\(name)(\(json))")
    }

    /// 页面发来的朗读消息：要念的句子、暂停继续、状态变化
    func handleSpeech(_ body: [String: Any]) {
        switch body["action"] as? String {
        case "speak":
            guard let id = body["id"] as? String, let text = body["text"] as? String, !text.isEmpty else { return }
            readAloud.speak(id: id, text: text, language: body["lang"] as? String ?? "")
        case "flush": readAloud.flush()
        case "pause": readAloud.pause()
        case "resume": readAloud.resume()
        case "state":
            let state = ReadAloud.State(rawValue: body["state"] as? String ?? "") ?? .stopped
            if speechState != state { speechState = state }
            #if DEBUG
            Logger(subsystem: "com.chengffei.leaf", category: "reader").info("speech state \(state.rawValue, privacy: .public)")
            #endif
        default: break
        }
    }

    /// 页面要重开、窗口要关：页面那头的状态没了，这头立刻住口
    func resetSpeech() {
        guard speechState != .stopped else { return }
        readAloud.flush()
        speechState = .stopped
    }

    func setChromeVisible(_ visible: Bool) { if !isPDF { call("leaf.setChromeVisible(\(visible))") } }

    var highlightCount: Int { annotations.filter { $0.kind == .highlight }.count }

    private func encode<T: Encodable>(_ value: T) -> String? {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(value) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func call(_ js: String) { webView?.evaluateJavaScript(js, completionHandler: nil) }
}

extension FocusedValues {
    @Entry var reader: ReaderModel?
}
