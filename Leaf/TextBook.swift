import Foundation

/// 纯文本书：读进内存后转成 FB2，交给 foliate 当 FictionBook 渲染。章节成为 FB2 的 section，目录随之生成。
/// 不写任何文件；阅读位置和标注仍按原文件的哈希认。
enum TextBook {
    /// 一个 section 超过这么多字节（UTF-8）就从段落边界切开，后面的块不带标题、不进目录。
    /// 与 chunks.js 对 EPUB 大章节的处理同理：WebKit 多栏排版耗时随章节体积线性增长
    static let chunkBytes = 64 * 1024
    /// 续块的 id 前缀，app.js 据此把续块从目录里拿掉
    static let continuationPrefix = "leaf-cont-"

    static let gb18030 = encoding(.GB_18030_2000)
    static let big5 = encoding(.big5_HKSCS_1999)

    private static func encoding(_ cf: CFStringEncodings) -> String.Encoding {
        String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(cf.rawValue)))
    }

    /// 认编码：有 BOM 按 BOM；合法 UTF-8 就是 UTF-8；否则在 GB18030（含 GBK、GB2312）和 Big5 之间由系统按字频判断。
    /// 个别坏字节不拒绝整本书，按有损转换读出来
    static func decode(_ data: Data) -> String {
        if data.starts(with: [0xEF, 0xBB, 0xBF]) { return String(decoding: data.dropFirst(3), as: UTF8.self) }
        if data.starts(with: [0xFF, 0xFE]) || data.starts(with: [0xFE, 0xFF]),
           let text = String(data: data, encoding: .utf16) { return text }
        if let text = String(data: data, encoding: .utf8) { return text }
        // UTF-8 里混了几个坏字节（拼接、下载不完整）：读坏的不到正常多字节字符的一成，就还是 UTF-8。
        // 中文 GBK、Big5 当 UTF-8 读，坏的远多于好的，不会误判
        let utf8 = String(decoding: data, as: UTF8.self)
        var good = 0, bad = 0
        for scalar in utf8.unicodeScalars where scalar.value >= 0x80 {
            if scalar == "\u{FFFD}" { bad += 1 } else { good += 1 }
        }
        if good > bad * 10 { return utf8 }
        // 只拿开头 64KB 判断编码（整本判断要一两秒），再整本转换；中途截断的半个字不影响判断
        let sample = data.prefix(65536)
        var converted: NSString?
        var lossy = ObjCBool(false)
        let raw = NSString.stringEncoding(for: sample, encodingOptions: [
            .suggestedEncodingsKey: [gb18030.rawValue, big5.rawValue],
            .useOnlySuggestedEncodingsKey: true,
            .allowLossyKey: true,
        ], convertedString: &converted, usedLossyConversion: &lossy)
        let encoding = raw == 0 ? gb18030 : String.Encoding(rawValue: raw)
        if let text = String(data: data, encoding: encoding) { return text }
        // 个别坏字节不拒绝整本书：逐段转换，转不了的再逐行、逐字，只丢坏掉的字
        return lossyDecode(data, encoding)
    }

    private static func lossyDecode(_ data: Data, _ encoding: String.Encoding) -> String {
        var out = ""
        var start = data.startIndex
        while start < data.endIndex {
            // 在换行处断开，避免把双字节字切成两半：GB18030 和 Big5 的字里都不会出现换行这个字节
            let limit = data.index(start, offsetBy: 65536, limitedBy: data.endIndex) ?? data.endIndex
            let end = data[limit...].firstIndex(of: 0x0A).map { $0 + 1 } ?? data.endIndex
            let piece = data[start..<end]
            if let text = String(data: piece, encoding: encoding) {
                out += text
            } else {
                for line in piece.split(separator: 0x0A, omittingEmptySubsequences: false).enumerated() {
                    if line.offset > 0 { out += "\n" }
                    out += String(data: line.element, encoding: encoding) ?? decodeByCharacter(line.element, encoding)
                }
            }
            start = end
        }
        return out
    }

    /// 有坏字节的一行：能读的字照读，读不了的字节换成 U+FFFD，再从下一个字节接着认
    private static func decodeByCharacter(_ line: Data, _ encoding: String.Encoding) -> String {
        var out = ""
        var i = line.startIndex
        while i < line.endIndex {
            // 单字节、双字节，再到 GB18030 的四字节
            let length = (line[i] < 0x80 ? [1] : [2, 4]).first { n in
                i + n <= line.endIndex && String(data: line[i..<i + n], encoding: encoding).map { out += $0 } != nil
            }
            if length == nil { out += "\u{FFFD}" }
            i += length ?? 1
        }
        return out
    }

    // MARK: 分章

    private static let headingPatterns: [NSRegularExpression] = [
        // 第一章、第12回、第三卷、第１０节，后面可跟章名
        #"^第[0-9０-９零〇一二三四五六七八九十百千万萬两兩]+[章回节節卷集部篇幕话話则則](?:$|[\s　:：.、·—-].{0,40}$|[^\s　，。！？,.!?]{1,30}$)"#,
        #"^(?:序章|序言|序|楔子|引子|引言|前言|自序|后记|後記|尾声|尾聲|终章|終章|番外|附录|附錄|完本感言)(?:$|[\s　:：.、·—-].{0,40}$)"#,
        #"^(?:Chapter|CHAPTER|Book|BOOK|Part|PART)\s+(?:[0-9]+|[IVXLCDM]+|[A-Za-z]+)\b[^a-z]{0,2}.{0,40}$"#,
        #"^(?:Prologue|PROLOGUE|Epilogue|EPILOGUE|Preface|PREFACE)\b.{0,40}$"#,
    ].map { try! NSRegularExpression(pattern: $0) }

    /// 一行像不像章节标题：要短、不像句子
    static func isHeading(_ text: String) -> Bool {
        let line = text.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? text
        guard !line.isEmpty, line.count <= 40, !line.contains("。"), !line.hasSuffix("，") else { return false }
        let range = NSRange(line.startIndex..., in: line)
        return headingPatterns.contains { $0.firstMatch(in: line, range: range) != nil }
    }

    private static func isCJK(_ c: Character?) -> Bool {
        guard let v = c?.unicodeScalars.first?.value else { return false }
        return (0x2E80...0x9FFF).contains(v) || (0xF900...0xFAFF).contains(v) || (0xFF00...0xFFEF).contains(v)
    }

    /// 硬换行的文本（Gutenberg 那种每行七十来字、空行分段）要把段内各行接起来；一行一段的（中文 TXT 常见）不动
    static func paragraphs(_ text: String) -> [String] {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces.union(["\u{3000}"])) }
        var blocks: [[String]] = [[]]
        for line in lines {
            if line.isEmpty { if !blocks[blocks.count - 1].isEmpty { blocks.append([]) } }
            else { blocks[blocks.count - 1].append(line) }
        }
        blocks.removeAll(where: \.isEmpty)
        guard isHardWrapped(blocks) else { return blocks.flatMap { $0 } }
        var out: [String] = []
        for block in blocks {
            var rest = block[...]
            // 块首是标题（CHAPTER I.）就单独成一段；紧跟的一行短章名（Down the Rabbit-Hole）并进标题，用换行隔开
            if let first = rest.first, isHeading(first) {
                rest = rest.dropFirst()
                if rest.count == 1, let name = rest.first, name.count <= 60 {
                    out.append(first + "\n" + name)
                    rest = rest.dropFirst()
                } else {
                    out.append(first)
                }
            }
            guard var joined = rest.first else { continue }
            for line in rest.dropFirst() {
                joined += isCJK(joined.last) && isCJK(line.first) ? line : " " + line
            }
            out.append(joined)
        }
        return out
    }

    /// 硬换行：空行分段、每段多行，且段内非末行长度都挤在同一个行宽附近（排版软件按固定宽度折的行）。
    /// 一行一段的中文 TXT 行长参差不齐，不会被误判
    static func isHardWrapped(_ blocks: [[String]]) -> Bool {
        let lineCount = blocks.reduce(0) { $0 + $1.count }
        guard blocks.count >= 3, Double(lineCount) / Double(blocks.count) >= 1.8 else { return false }
        let inner = blocks.flatMap { $0.dropLast() }.map(\.count)
        guard inner.count >= 10 else { return false }
        let width = inner.sorted()[inner.count * 9 / 10]
        guard width <= 120 else { return false }
        let near = inner.filter { Double($0) >= Double(width) * 0.6 && $0 <= width + 2 }.count
        return Double(near) / Double(inner.count) >= 0.7
    }

    // MARK: 转 FB2

    private static func escape(_ s: String) -> String {
        var out = ""
        out.reserveCapacity(s.utf8.count)
        for scalar in s.unicodeScalars {
            switch scalar {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            case "\"": out += "&quot;"
            // XML 1.0 不允许的控制字符，DOMParser 遇到会整本解析失败
            case _ where scalar.value < 0x20 && scalar != "\t": continue
            case "\u{FFFE}", "\u{FFFF}": continue
            default: out.unicodeScalars.append(scalar)
            }
        }
        return out
    }

    static func fb2(from data: Data, title: String) -> Data {
        let text = decode(data)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let paras = paragraphs(text)
        let cjk = text.unicodeScalars.prefix(20_000).filter { isCJK(Character($0)) }.count
        let lang = cjk > 200 ? "zh" : "en"

        var body = ""
        var sectionBytes = 0
        var continuation = 0
        var open = false
        func startSection(heading: String?) {
            let first = !open
            if open { body += "</section>\n" }
            if let heading {
                let lines = heading.split(separator: "\n").map { "<p>\(escape(String($0)))</p>" }.joined()
                body += "<section><title>\(lines)</title>\n"
            } else if first {
                // 第一章之前的部分（书名、作者、序）：留在目录里，foliate 拿第一段当条目名
                body += "<section>\n"
            } else {
                body += "<section id=\"\(continuationPrefix)\(continuation)\">\n"
                continuation += 1
            }
            open = true
            sectionBytes = 0
        }
        for para in paras {
            if isHeading(para) {
                startSection(heading: para)
                continue
            }
            if !open || sectionBytes >= chunkBytes { startSection(heading: nil) }
            body += "<p>\(escape(para))</p>\n"
            sectionBytes += para.utf8.count
        }
        if open { body += "</section>\n" } else { body += "<section><p></p></section>\n" }

        let xml = """
        <?xml version="1.0" encoding="UTF-8"?>
        <FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
        <description><title-info><book-title>\(escape(title))</book-title><lang>\(lang)</lang></title-info></description>
        <body>
        \(body)</body>
        </FictionBook>
        """
        return Data(xml.utf8)
    }
}
