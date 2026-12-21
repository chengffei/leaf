import AVFoundation
import NaturalLanguage
import OSLog

private let log = Logger(subsystem: "com.chengffei.leaf", category: "reader")

/// 朗读的发声一半：页面（Web/readaloud.js）一句一句送来文字，这里用系统语音念，念到哪句回报哪句。
/// 全在本机合成，不联网；文字念完即丢，不落盘
@MainActor
final class ReadAloud: NSObject, AVSpeechSynthesizerDelegate {
    enum State: String { case stopped, playing, paused }

    static let rateRange: ClosedRange<Double> = 0.3...0.7
    static var defaultRate: Double { Double(AVSpeechUtteranceDefaultSpeechRate) }

    /// 一句开始念 / 念完，参数是页面给的句子 id
    var onStart: (String) -> Void = { _ in }
    var onFinish: (String) -> Void = { _ in }

    private let synthesizer = AVSpeechSynthesizer()
    /// 排着队和正在念的句子；被 flush 掉的不在这里，它们迟到的回调就此作废
    private var queued: [ObjectIdentifier: (utterance: AVSpeechUtterance, id: String)] = [:]
    private var voices: [String: AVSpeechSynthesisVoice?] = [:]

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func speak(id: String, text: String, language: String) {
        let utterance = AVSpeechUtterance(string: text)
        let code = language.isEmpty ? Self.recognize(text) : language
        if voices[code] == nil { voices[code] = .some(Self.voice(for: code)) }
        if let voice = voices[code] ?? nil { utterance.voice = voice }
        utterance.rate = Float(min(max(ReaderSettings.shared.speechRate, Self.rateRange.lowerBound), Self.rateRange.upperBound))
        #if DEBUG
        // 测试用：照常按时间念、照常回报，只是不出声
        if UserDefaults.standard.bool(forKey: "LeafSpeechMute") { utterance.volume = 0 }
        log.info("speech speak \(id, privacy: .public) lang=\(language, privacy: .public) voice=\(utterance.voice?.language ?? "default", privacy: .public)/\(utterance.voice?.name ?? "", privacy: .public) rate=\(utterance.rate) \(text.prefix(40), privacy: .public)")
        #endif
        queued[ObjectIdentifier(utterance)] = (utterance, id)
        synthesizer.speak(utterance)
    }

    /// 丢掉排队的句子并立刻住口（停止、读者翻页后重排）
    func flush() {
        queued.removeAll()
        if synthesizer.isSpeaking || synthesizer.isPaused { synthesizer.stopSpeaking(at: .immediate) }
    }

    func pause() { synthesizer.pauseSpeaking(at: .immediate) }
    func resume() { synthesizer.continueSpeaking() }

    // MARK: 语音

    /// 没给语言（元数据说是中日韩、正文却不是）：按这句的文字认
    private static func recognize(_ text: String) -> String {
        NLLanguageRecognizer.dominantLanguage(for: text)?.rawValue ?? ""
    }

    /// 语言没带地区时的默认地区；不在表里的取该语言的第一个语音
    private static let defaultRegion = ["en": "US", "zh": "CN", "ja": "JP", "ko": "KR", "fr": "FR", "de": "DE", "es": "ES", "pt": "BR", "it": "IT", "ru": "RU", "nl": "NL", "ar": "001", "sv": "SE"]

    /// 书的语言代码（en、eng、zh-Hant、ja-JP…）→ 系统语音。同语言里装了增强版、高级版的优先
    static func voice(for code: String) -> AVSpeechSynthesisVoice? {
        guard !code.isEmpty else { return nil }
        let language = Locale.Language(identifier: code.replacingOccurrences(of: "_", with: "-"))
        guard let base = language.languageCode?.identifier(.alpha2) ?? language.languageCode?.identifier else { return nil }
        let all = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == base || $0.language.hasPrefix(base + "-") }
        guard !all.isEmpty else { return nil } // 系统没有这种语言的语音：用默认语音
        let explicitRegion = code.replacingOccurrences(of: "_", with: "-").split(separator: "-").dropFirst()
            .first { $0.count == 2 || ($0.count == 3 && $0.allSatisfy(\.isNumber)) }.map { $0.uppercased() }
        var candidates: [String] = []
        if let explicitRegion { candidates.append("\(base)-\(explicitRegion)") }
        // 中文没写地区：繁体给台湾国语，其余普通话
        if base == "zh", explicitRegion == nil { candidates.append(language.script?.identifier == "Hant" ? "zh-TW" : "zh-CN") }
        // 读者自己的系统语言里有这种语言的，照他的口音（en-GB 的读者听英音）
        if base != "zh", let preferred = Locale.preferredLanguages.first(where: { $0 == base || $0.hasPrefix(base + "-") }) {
            if let region = Locale.Language(identifier: preferred).region?.identifier { candidates.append("\(base)-\(region)") }
        }
        if let region = defaultRegion[base] { candidates.append("\(base)-\(region)") }
        let chosen = candidates.lazy.compactMap { AVSpeechSynthesisVoice(language: $0) }.first { $0.language.hasPrefix(base) } ?? all[0]
        // 同一语言地区里音质更好的（读者自己下载的增强版、高级版）
        let better = all.filter { $0.language == chosen.language && $0.quality.rawValue > chosen.quality.rawValue }
            .max { $0.quality.rawValue < $1.quality.rawValue }
        return better ?? chosen
    }

    // MARK: AVSpeechSynthesizerDelegate
    // 回调不保证在主线程；按到达顺序转回主线程再查表

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        let key = ObjectIdentifier(utterance)
        DispatchQueue.main.async { MainActor.assumeIsolated {
            guard let id = self.queued[key]?.id else { return }
            #if DEBUG
            log.info("speech didStart \(id, privacy: .public)")
            #endif
            self.onStart(id)
        } }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let key = ObjectIdentifier(utterance)
        DispatchQueue.main.async { MainActor.assumeIsolated {
            guard let id = self.queued.removeValue(forKey: key)?.id else { return }
            #if DEBUG
            log.info("speech didFinish \(id, privacy: .public)")
            #endif
            self.onFinish(id)
        } }
    }
}
