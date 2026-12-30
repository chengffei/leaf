# Development

Leaf 的定位是**快捷打开的纯阅读器**：双击打开 → 读 → 关窗即退出。不做书架、不做导入、不复制文件。新功能请先对照这一条。

## 构建

需要 Xcode 26 与 [XcodeGen](https://github.com/yonaskolb/XcodeGen)。工程文件由 `project.yml` 生成，改配置请改 yml，不要改 pbxproj。

```sh
xcodegen generate
./scripts/install.sh   # Release 构建 → /Applications/Leaf.app（Leaf 正在运行时会拒绝）
./scripts/make-dmg.sh  # 打两份 DMG，默认输出到 ~/Downloads：Leaf-<版本>.dmg 通用版（发布时传成 Leaf.dmg），Leaf-<版本>-AppleSilicon.dmg 只含 arm64
```

只编译调试版：

```sh
xcodebuild -project Leaf.xcodeproj -scheme Leaf -configuration Debug \
  -derivedDataPath .build/DerivedData build
```

若 `xcode-select` 指向的是 Command Line Tools，命令前加 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`（两个脚本已自带）。

## 架构

| 层 | 文件 | 职责 |
|---|---|---|
| 文档 | `BookDocument.swift` | `DocumentGroup(viewing:)` 只读；整本读入内存，SHA-256 作为书的身份 |
| 桥 | `BookSchemeHandler.swift` | `leaf://app/*` 读 bundle 里的 `Web/`；`leaf://app/book` 给出当前书的字节（必须与页面同源，跨 host 会被 fetch 拦截）；FB2、FBZ、CBZ 带扩展名请求（`book.cbz`），foliate 只能靠文件名认这三种 |
| 窗口 | `BookWindow.swift` `ReaderModel.swift` | `ZStack`：正文铺满，左侧浮动玻璃面板 `TOCPanel`（宽 300，`regularMaterial`，不推挤正文、不重排书页）有两页：目录（JS 压平回传，选中态 = 当前章节，点选 = 跳转并收起）和查找（`SearchPanel`：原生输入框，停 300 毫秒即搜，结果按章节分组，JS 以 `search` 消息流式回传）；`WindowChrome` 隐藏窗口标题，红绿灯与工具栏仅在目录打开、Aa 面板打开或鼠标停在顶部时淡入；主题的浅 / 深色靠 `.preferredColorScheme` 改窗口外观 |
| 视图 | `ReaderView.swift` | `WKWebView`（`ReaderWebView` 子类接管右键菜单：保留系统的拷贝 / 查询 / 翻译，加翻页、目录、查找、设置）；接收 JS 消息：relocate 存进度、外链交给浏览器；只放行 leaf / blob / about / data |
| 设置 | `ReaderSettings.swift` `SettingsView.swift` `TypographyPanel.swift` | 全局设置，`ReaderPrefs` 整包 JSON 推给页面。`SettingsView` 是「设置… ⌘,」窗口（全部选项）；`TypographyPanel` 是工具栏 Aa 弹层（只有字号和主题）。字号 = 书页根字号 `html { font-size: N% }`（作用于 em / rem / % 字号，写死 px 的书不受影响）；行距三档以 `!important` 覆盖书本；页边距三档 = foliate 的 `gap` / `margin` 属性（数值在 app.js `MARGINS`）；字体 原书 / 黑体 / 宋体 / 任意已安装家族（`NSFontManager`）；字重 0 到 4 = `-webkit-text-stroke` 描边（任何字体都生效，不抹平标题粗细）；对齐、段距、字距见 app.js `prefsCSS`；版心宽度四档 + 分栏三档 = foliate 的 `max-inline-size` / `max-column-count`；主题四档。`Preset` 是一套排版（不含主题），内置四套在 `Preset.builtins`，自定义存 `UserDefaults["presets"]` |
| 竖排 | `ReaderSettings.WritingMode` + app.js `WRITING_CSS` `isVertical` `pageLeft/pageRight` | foliate 按章节 body 的 computed writing-mode 决定竖排分页（paginator `getDirection`），所以强制竖排 / 横排只是注入 `html, body { writing-mode: … !important }`，但只在章节加载时生效：`setPrefs` 发现 writing 变了就 `post({ type: 'reopen' })`，Swift 用 `ReaderView.pageURL` 带当前位置重开。竖排时 `max-inline-size` 管的是文字高度，`applyLayout` 改成撑满、单栏；章节 `load` 后再调一次 `applyLayout`（原书竖排要等文档加载才知道）。翻页：从右往左的书（`book.dir === 'rtl'`）和竖排书左边是下一页，键盘、点击区、触控板横滑都走 `pageLeft/pageRight`，别用 foliate 的 goLeft/goRight（只看 book.dir，强制竖排的横排书会反）。日韩字体：`cjkFontCSS` 按 `html:lang(ja|ko)` 覆盖内置黑体 / 宋体 / Literata 栈。测试书 `TestBooks/neko-*.epub` |
| 状态 | `ReadingPosition.swift` | 阅读位置：`UserDefaults["position.<sha256>"] = CFI`。另有两项小状态存在 WebView 的 localStorage（`leaf.progressMode` 进度指示模式、`leaf.readingSpeed` 阅读速度样本），所有书共用。设置「通用 › 阅读记录」一键清除：删全部 `position.*`，清 localStorage，再通知开着的书 `leaf.resetSpeed()`（否则下次翻页把内存里的速度写回去）。窗口只记一份 `bookWindowFrame`（全局，不按书）；`askedDefaultEPUB` 记是否问过设为 EPUB 默认阅读器。标注不在这里，见「标注」行 |
| 标注 | `Annotations.swift` + app.js「标注」段 | 高亮、笔记、书签。按书的内容哈希存 `~/Library/Containers/com.chengffei.leaf/Data/Library/Application Support/Leaf/Annotations/<sha256>.json`（沙盒路径），书文件不动。JS 侧按 CFI 建 Map，foliate 的 `addAnnotation({ value: cfi })` 画层（`draw-annotation` 用 `Overlayer.highlight`，颜色四种），每节画层建好时（`create-overlay`）把属于该节的高亮补画；选区 `mouseup` 弹 `#sel` 小条（颜色点、笔记、拷贝、查词），点高亮（`show-annotation`）弹 `#annot` 卡片（改色、笔记、拷贝、删除）。书签 = 当页起点 CFI，`relocate` 时用 `compareBoundaryPoints` 判断当页是否有书签（`isPointInRange` 把页尾也算在内，上一页会误判），右上角 `#bookmark` 角标，工具栏浮现时让位（`leaf.setChromeVisible`）。JS 回报 `annotation`（add / update / remove）与 `order`（按 CFI 排序的 id 列表），Swift 侧 `ReaderModel.annotations` 存盘、面板第三页「标注」按章节分组。导出走 `NSSavePanel`：Markdown，或 Kindle 的 My Clippings.txt（BOM 加 CRLF，Readwise、Obsidian Kindle 插件按它解析）。查词：`lookup` 消息带选中词与选区左下角，`webView.showDefinition(for:at:)` 弹系统词典（⌃⌘D 或小条上的「查词」）。设置「通用 › 标注与高亮 › 删除…」整目录删掉并通知开着的书擦画层。PDF 窗口不给标注页签。**CFI 解析必须 await**：分块后 `book.resolveCFI` 返回 Promise，同步读 `.index` 会拿到 -1。性能基线（红楼梦 330 条，Debug 用 `-LeafDebugSeed N` 造数据，`perf()` 回报到日志）：解析全部 CFI 27ms，一节 46 条高亮画完 24ms，翻页不受影响。**读写出错不能静默**：JSON 解不开就把原文件改名为 `<sha256>.damaged-<时间>`，逐条找回能读的，再弹提示；连读取都失败就停止保存这本书，免得盖掉原文件；存盘和导出失败也弹提示。**TXT 的标注按原文归位**（`Web/relocate.js`）：TXT 的 CFI 带章节序号，分章规则一改就错位，所以开书时逐条比对原文，对不上就全书找，取离原位置最近的一处，找不到的原样留着；阅读位置没存原文，仍可能错位 |
| 检查更新 | `UpdateChecker.swift` | 菜单「Leaf › 检查更新…」，只有点了才联网。同时问 GitHub 发布页的跳转地址和 jsDelivr，取较新的版本号，每处最多等 8 秒；有新版只打开发布页，不下载 |
| TXT | `Leaf/TextBook.swift` + app.js `dropContinuations` | 纯文本在 `BookDocument` 里转成 FB2，再按 FB2 交给 foliate（`format` 为 `fb2`），不写文件；身份哈希按原文件算。编码：有 BOM 按 BOM，合法 UTF-8 即 UTF-8，否则取开头 64KB 让 `NSString.stringEncoding` 在 GB18030 与 Big5 间判断，再整本转换，坏字节逐段有损读。分章：「第X章 / 回 / 节 / 卷」、序章楔子番外等、Chapter / Part / Prologue，行长 ≤40 且不含句号才算。硬换行文本（空行分段、段内行长挤在同一行宽附近，Gutenberg 式）把段内行接起来，一行一段的中文 TXT 不动。超过 64KB 的章节在段落边界切块，续块 id 为 `leaf-cont-N`、不带标题，app.js 开书时把它们从目录拿掉。登记为 Alternate，不抢文本编辑器。测试：红楼梦 2.6MB 的 GBK、Big5、UTF-8 都是 121 节，GB18030 转换约 0.5 秒 |
| 原书样式让位 | app.js `overrideBookStyles` | 设置「覆盖原书样式」，默认开（`overrideStyles`）。章节加载时改写书本自己的样式表与行内样式：px、pt 和 medium 这类绝对字号换算成 rem（原书比例不变，跟着字号设置走）；去掉文字颜色、底色（带图片的 background 保留）、`font[color]` 与 `bgcolor`。带 `!important` 的不动（Leaf 注入的都带）。只在加载时做，开关一改就 `reopen` 重开页面。字体不归它管：选了字体本来就全书生效，选「原书」就是要原书字体 |
| PDF | `Leaf/PDFReader.swift` | PDF 不走 WebView，用 PDFKit 连续滚动：目录取 PDF 大纲，查找用 `beginFindString`（最多 500 条，150 ms 批量推给列表），缩放是每窗口「适合宽度」的 50–300%，主题由 `ThemedPage` 画完原页再用混合模式着色，进度存 `pdf:<页码>` |
| 渲染 | `Web/app.js` + `Web/foliate/` | [foliate-js](https://github.com/johnfactotum/foliate-js) 内置（版本见 `Web/foliate/VERSION`，移除了 PDF / OPDS / 示例）。**本地补丁只有一处**：`paginator.js` 把 `max-column-count-portrait` 开放为属性（上游写死竖窗 1 栏），升级时要重打。`Web/chunks.js` 在交给 foliate 前把 EPUB 里超过 128KB 的章节切成约 64KB 一块的虚拟章节（见下「大章节分块」） |
| 朗读 | `Web/readaloud.js` `Leaf/ReadAloud.swift` | 两半：页面管分句、高亮、翻页，Swift 管发声。页面按块级元素分段（`<br>` 只在前一句说完或连着两个时才断），段内用 `Intl.Segmenter` 按句切，映射回文本节点得到每句的 Range；`rt`、`rp` 不念。每句以 `speech` 消息（`speak`，带 id、文字、语言）交给 Swift，始终多排一句，句间不断气；Swift 用 `AVSpeechSynthesizer` 一句一个 utterance，`didStart` / `didFinish` 回调 `leaf.readAloud.didStart(id)` / `didFinish(id)`，页面据此把这句画到 foliate 的画层上（键 `leaf-speak`）、句首不在当前页就 `scrollToAnchor` 翻页，一节念完 `renderer.nextSection()` 接着念，没有下一节就停。状态（stopped / playing / paused）页面说了算，`state` 消息同步给 `ReaderModel.speechState` 换按钮与菜单；暂停、继续、住口是 `pause` / `resume` / `flush` 消息。读者自己翻页或跳转（`readAloud.userMoved()`，在 `turn`、`jumpTo` 等处调）后从新的一页重排；暂停中翻页则记下，继续时再重排。语言：元数据的语言，但这一节实际以中日韩文字为主时按文字定（有假名是日文、谚文多是韩文、其余中文），元数据标中日韩而正文不是时交给 Swift 的 `NLLanguageRecognizer`；Swift 把语言代码换成系统语音（`ReadAloud.voice(for:)`，同语言装了增强版的优先）。语速是设置「阅读 › 朗读」的滑杆，存 `speechRate`（AVSpeech 的 rate，0.3 到 0.7，不是线性倍速所以不标倍数），不推给页面。入口：工具栏按钮、「显示 › 朗读 ⇧⌘R」、右键菜单，Esc 或停止按钮结束；关窗、页面重开时 `resetSpeech`。PDF、漫画和固定版式不提供。不联网、不存任何东西；Debug 构建才把念的句子写进日志（`[reader] speech …`），启动参数 `-LeafSpeechMute YES` 静音照常计时回调、`-LeafDebugReadAloud YES` 开书即念 |
| Star 提示 | `Leaf/StarPrompt.swift` | 一次性的 GitHub Star 提示，照 Uptick 的做法。每开一本书（含 PDF）`bookOpenCount` 加一，第一次开书的日期记在 `firstBookOpenDay`（只记次数和日期，不记是哪本书）；开到第 5 本、且当天不是第一次开书那天，开书 3.5 秒后在书页底部出一条（和默认阅读器提示同一个样子，两条不同时出）。一出现就写 `starPromptShown`，之后不再出、也不再计数；「Leaf › 在 GitHub 上给 Leaf 点 Star…」菜单项同样会写它。Debug 构建加 `-LeafForceStarPrompt YES` 可强制显示 |
| 本地化 | `Leaf/Localizable.xcstrings` `Web/strings.js` | 源语言英文，另 7 种（zh-Hans、zh-Hant、ja、ko、fr、de、es）。Swift 侧：SwiftUI 的 `Text` / `Button` / `.help` 等直接写英文 key；枚举标签和 `NSMenuItem` 用 `String(localized:)`；自定义辅助函数的标题参数必须是 `LocalizedStringKey`，用 `String` 就不查表。网页侧：`ReaderPrefs.lang` 带上 app 实际用的本地化，`strings.js` 里 `t(key, ...args)` 按 `%@` 替换；两张表的 key 都是英文原文，加文案要两边都加。设置里的「语言」项写 `AppleLanguages`（跟随系统 = 删掉这个键），下次启动生效；「立即重新打开」用 `open -n` 带上当前打开的书再 `terminate` |
| 图标 | `Leaf/Leaf.icon` | Icon Composer 格式，两层手写 SVG |
| 介绍页 | `scripts/site/index.template.html` `scripts/site/build.py` | **改模板，不要直接改 `docs/*.html`**。`python3 scripts/site/build.py` 生成八种语言：英文在 `docs/index.html`，其余在 `docs/<zh|zh-hant|ja|ko|fr|de|es>/index.html`。模板只写英文和简中（`<span lang>`），其他六种在 `scripts/site/i18n/<lang>.json` 按英文原文查译文，缺一条就报错；各语言的标题、描述、日期格式在 build.py 的 `PAGES`，译文可以按本语言读者改重点（日文、繁中强调竖排，韩文提字体，法德西提断词）。导航语言菜单是 `<details>`，不靠 JS；hreflang 八种加 x-default，`docs/sitemap.xml` 也由脚本生成。版本号取自 `project.yml`，FAQ 结构化数据从页面 FAQ 解析。`docs/llms.txt` 手工维护。页面里的截图用 WebP：build.py 用 cwebp（`brew install webp`）把 `docs/images/reading*.png`、`toc*.png` 转成同名 .webp，PNG 留给 OG 和结构化数据。首屏 h1 是眉题（关键词），大标语是 `.headline` |
| 安装包 | `scripts/make-dmg.sh` `scripts/dmg/background.swift` | 背景图由脚本绘制；窗口 640×460，图标中心 (170,150) / (470,150) 与背景箭头对齐，挪图标须同步改箭头坐标 |

调试：Debug 构建开启了 `isInspectable`，可在 Safari ›「开发」菜单里检查 Leaf 的页面。JS 端的报错与 `console.error/warn` 会转发到系统日志（subsystem `com.chengffei.leaf`）。

## 踩过的坑

- 存储面板要 `com.apple.security.files.user-selected.read-write`：只有 read-only 时 `NSSavePanel` 静默不弹，日志里一句 `Unable to display save panel`（11-23 导出标注踩到）

- **沙盒里的 WKWebView 需要 `com.apple.security.network.client`**，否则 WebContent 进程直接崩溃、页面全空。书始终只从本地读取。
- **书里的脚本和联网靠 CSP 加内容规则挡**：foliate 的 iframe 必须带 `allow-scripts`（WebKit 的事件监听要它），上游要求使用方自己加 CSP。`BookSchemeHandler` 给每个响应带 `Content-Security-Policy`，书页是 blob，会继承。因此 `reader.html` 不能写内联脚本（放 `report.js`），页面要用新的资源来源得先改策略。CSP 管不到 `<link rel="preconnect">`，另用 `WKContentRuleList` 拦掉所有 http(s)。`/book` 的响应带 `nosniff`，免得书的字节被当成同源脚本引用
- **foliate 的 `goTo` 失败只打日志不抛错**，页面会静默留白。`app.js` 已兜底：初始化后未渲染则退回第一节。
- **不要用 `WKWebView.pageZoom` 调字号**：非 100% 时 foliate 分页混用缩放前后的尺寸，右侧会露出半截下一栏。
- **章首空白栏**：书的 CSS 常给章节标题加 `page-break-before: always`，WebKit 多栏把它当断栏，每章前多出一整栏空白。`app.js` 只对每段开头那串元素取消断开。
- **目录为什么浮动**：10-24 前是 `NavigationSplitView` 推挤式侧栏，打开目录会让书重新分页，读者刚看到的那页就变了。目录是瞬态工具（开、选、关），改成覆盖层；将来的标注、查找结果面板也走这条路。正文仍只忽略顶部安全区。
- **脚注弹窗**：用 foliate 自带的 `FootnoteHandler` 识别（epub:type、role、上标三种）。注释视图必须在 `before-render` 时就挂进页面，iframe 不在文档里没有 `contentDocument`；主视图的 `foliate-view` 定位规则要限定 `body >`，否则会套到卡片里。
- **返回**：foliate 每次 `goTo` 压一条历史，翻页只改写当前那条，`history.back()` 回到跳走前实际读到的位置。「返回」提示按用户亲手翻页计数收起，别用 relocate 计数（一次跳转会触发好几次）。
- **标题字号上限**：转换书常把标题设成正文 2.5 倍，`capHeadings` 把超过 1.8 倍的压到 1.8 倍（rem 写法，调字号仍等比）；标题行高统一 1.35。
- **目录折叠**：JS 回传压平的目录，`ReaderModel.setTOC` 按深度补父子关系。超过 50 条且有层级时默认只展开当前那一支；当前章节被折叠时高亮最近的可见祖先，不强行展开。
- **深色模式黑字**：很多书在行内写死 `color:rgb(0,0,0)`，深底上看不见。`app.js` 的 `markDarkText` 在每节加载时给深灰到纯黑的元素打 `data-leaf-dark`，`bookCSS` 只在深色模式把它们改成 `CanvasText`；有色相的字（红、蓝强调）不动。
- **深色模式白底**：Gutenberg 等书写死 `body { background: white }`，配上上面改白的字就整页看不见。深色（跟随系统或强制）时 `THEME_CSS.dark` 把 `html` 底色压成深灰、`body` 透明；米黄同理染色。
- **主题切换**：浅 / 深靠 SwiftUI `.preferredColorScheme` 改窗口外观，WebView 的 `prefers-color-scheme` 跟着变。直接改 `NSWindow.appearance` 会被 SwiftUI 覆盖回去，别走那条路。
- **分栏**：foliate 的栏数 = `min(max-column-count, ceil(宽度 / max-inline-size))`，竖窗另有上限 `--_max-column-count-portrait`（上游写死 1，已补丁为属性）。「双栏」把每栏上限压到半个窗口并在 resize 时重算。
- **右键菜单**：`WKWebView.willOpenMenu` 里按 identifier 后缀（`Copy` / `LookUp` / `Translate`）筛系统项，其余换成自己的；系统会再追加「服务」子菜单，拦不掉。打开设置窗口只能用 SwiftUI 环境里的 `openSettings`（`BookWindow` 塞进 `ReaderModel`），`NSApp.sendAction(showSettingsWindow:)` 在 macOS 15 上无效。
- **进度指示**：foliate 的 `relocate` 带 `location`（1 位置 = 1500 字节）和 `time`（按固定 1600 字节/分钟算）。Leaf 把 `time` 换回剩余字节，再除以本人速度：每次亲手翻页（`turn()`）记时刻与字节位置，下一次 relocate 时把间隔（2 秒到 5 分钟之内才算）和推进字节累计进样本；样本不足 3 分钟显示「测算中」，超过 120 分钟按半衰减淡出旧样本。
- **查找**：`view.search()` 是异步生成器，整本逐节扫；第一处命中立刻跳转，结果每 150 毫秒批量回传给面板，只推新增的那段（`offset` 起），跳到第几处只推序号；最多 500 处（与 PDF 一致），满了就停扫，计数显示「500+」。常用字一搜上万处，整表重推曾让每次回传卡住主线程约 0.5 秒。换关键词时用 run 计数器作废旧搜索。输入框是原生的（面板查找页），网页里不再有查找条。
- **大章节分块**：WebKit 多栏排版耗时随章节体积线性增长（1.2MB 单章开书约 3 秒）。`chunks.js` 只改书对象：`sections` 换成虚拟章节，`resolveHref` / `resolveCFI` 先按原章节解析再定位到块，foliate 不打补丁。块外节点不删，元素清空、去掉属性并挪到页面外，文本置空，所以 DOM 路径与原章节一致，CFI 照旧按原章节生成，老进度直接可用。占位别用 `display: none`（矩形在原点，会被 foliate 算进第一页的可见范围），也别用原位零高块（会被算进最后一页）；两种都会让章节名标错。占位用 `position: fixed` 挪出去，别用 `absolute`：absolute 的占位仍在多栏排版里，一块里有上万个时光排它们就要两秒多（fixed 约 0.15 秒）。切分单位默认是正文容器的直接子节点；某个子节点比一整块还大、又是 div、section、p、span 这类包装元素时往里展开，拿它的子节点当单位（`SPLITTABLE`；表格、有序列表、ruby 不展开），所以「标题之外全文包在一个 div 里、靠 `<br>` 分行」的书（青空文庫转出的 EPUB 常见）也切得开。展开后的包装元素在它跨到的每一块里都留着外壳。块边界尽量落在 `<br>`、块级元素或包装元素的边上，等不到就在超出半块时硬切。哪个节点落在哪一块每次现算、不落盘，所以切法改了不影响存下的 CFI。回归办法：无头 WKWebView 里新旧 chunks.js 对同一本书各切一遍，比各块文字拼接是否等于原章节、原章节上取样的 CFI 在新分块里能否解析回同一段文字（12-21 用过，脚本没进仓库，思路记在这里）。目录片段落在块外时，占位里留同 id 的空 `span`，目录进度才能按文档顺序比较。代价：块边界强制换页，上一块末页可能半页留白。MOBI / AZW3 和固定版式不切
- **跳转**：`⌘L` 弹网页小条（右下角，避开左侧面板），带 % 是百分比，超过 100 是位置号；100 以内看右下角，正显示位置就当位置号，否则当百分比；状态行悬停出现 `<input type=range>` 滑杆，`change` 时 `goToFraction`。两者都压一条「返回」。
- **图片放大**：书页 `dblclick` 命中 `<img>` 或 `<svg><image>`（封面常用）就把 blob 地址放进宿主页的 `#lightbox`；网格单元高度不定，图片尺寸要用 `vw` / `vh` 限制。
- **GUI 测试与中文输入法**：`keystroke` 打英文会被拼音输入法截住（候选条一出，Enter / Esc 都归它）。给输入框赋值用 `scripts/ax.swift settext <文本>`，弹出菜单用 `popup <序号> <菜单项>`。
- **标题与工具栏**：别用 `.toolbar(removing: .title)`，工具栏会向左收拢、Aa 挤到目录按钮旁；改用 `titleVisibility = .hidden` 加 `ToolbarSpacer(.flexible)`。窗口标题不能露出来：书页自带白底（如封面）会铺到标题下，深色模式的浅色标题字被盖住。
- **SF Symbol 会随系统语言本地化**（`textformat.size` 在中文下显示「大小」），工具栏按钮固定用英文变体。
- **放大快捷键绑 `=`**：绑 `+` 时 `⌘=` 不触发。
- **构建目录里的 .app 会被 LaunchServices 登记**，Finder 可能打开旧版；`install.sh` 会注销它们并刷新图标缓存。
- **GUI 自动化测试**（`scripts/ax.swift`）会真实点击窗口：启动时加 `--args -ApplePersistenceIgnoreState YES` 避免恢复你正在读的书，脚本只对标题以 `alice` / `hongloumeng` 开头的窗口动手。
- **CBZ 和 EPUB 都是 zip，FB2 没有魔数**：foliate 按文件名区分。`BookDocument.format` 带进页面网址，`app.js` 再拿 `book.<ext>` 去取书；不带扩展名时 CBZ 会被当成 EPUB 打开失败。`.fb2.zip` 不登记，按扩展名系统只认得 `.zip`
- **DRM**：foliate 遇到不认识的加密只 `console.warn`，照样渲染出乱码或空白。`app.js` 开书前自查：MOBI / AZW3 看记录 0 第 12 字节的 PalmDOC 加密类型；EPUB 有 `rights.xml`（Adobe）、`sinf.xml`（Apple），或 `encryption.xml` 里有字体混淆以外的算法，就显示「这本书有 DRM 保护」。zip 里没有的文件 `loadText` 直接返回 `null`（不是 Promise），别链 `.catch`
- **窗口位置**：`WindowChrome` 挂上窗口时先同步读出 `bookWindowFrame`，下一轮主循环再套用并注册 didMove / didResize / didEndLiveResize 监听；先注册会把 SwiftUI 摆放时的默认尺寸存回去。已有书窗口时只沿用大小，位置交给系统错开
- **默认打开方式**：EPUB、PDF 登记的是 Alternate，装着「图书」「预览」的 Mac 上双击不进 Leaf。第一次在 Leaf 里读 EPUB 时底部提示一次（`DefaultReader`），点了调 `NSWorkspace.setDefaultApplication`，系统会弹确认。Debug 构建加启动参数 `-LeafForceDefaultPrompt YES` 可强制显示
- **GUI 测试会写真实数据**：Debug 版和正式版同一个 bundle id，共用偏好和 WebKit 数据。测清除阅读记录前要备份偏好（`defaults export <容器 plist>`）和 `Library/WebKit/WebsiteData`
- **别从 /private/tmp 下运行测试副本**：把 .app 拷到临时目录再开，窗口出来但书页全空（标题停在文件名），拷到 `.build/` 下就正常，不是代码问题（12-21 测通用版时踩到）
- **朗读为什么不用 foliate 的 tts.js**：它把一段正文转成带 `<mark>` 的 SSML。实测系统语音（Samantha、婷婷、Kyoko）合成到缓冲区时会报这些书签标记，技术上走得通；没用是因为 SSML 的文字取自整段的克隆，`<rt>`、`<rp>` 也在里面，带 ruby 的日文会把读音再念一遍，要过滤只能改 tts.js；每句的 Range 又是私有的。分句思路照它的（块级元素分段加 `Intl.Segmenter`）
- **朗读的高亮别用 CSS 自定义高亮**（`::highlight`）：WebKit 只给 ruby 里的字上了色，普通文本节点不画（12-21 实测）；另外 `overrideBookStyles` 会把注入样式表里不带 `!important` 的 `background-color` 一并去掉。现在画在 foliate 画层上，重排时它自己重画
- **`Intl.Segmenter` 把源码里的换行当强制断句**：硬换行的文本（Gutenberg 版权页）会被半句半句切开，分句前先把换行换成等长的空格
- **GUI 测试发按键前先确认前台是测试实例**：`ax.swift key` 发的是全局按键，Debug 版没到前台时会落到当时的前台应用（12-21 有一次 Esc 和 ⌘, 落到了别的应用）。能用辅助功能动作（按按钮、点菜单项）就别发按键
- **无头 WKWebView 跑测试会被挂起**：不挂在可见窗口上的 WKWebView，网页进程跑一会儿就停（CPU 0%），要放进一个真的窗口并 `orderFrontRegardless`
- 下载的测试书可能不完整：先 `unzip -t`（EPUB）或检查 PDB 末记录偏移（MOBI/AZW3），再怀疑代码。

## 测试书

`TestBooks/` 收录 Project Gutenberg 的公有领域书籍：《爱丽丝梦游仙境》的 EPUB / AZW3 / MOBI 三种格式，以及《紅樓夢》EPUB（中文排版）。另有青空文庫《吾輩は猫である》自造的三本：`neko-horizontal`、`neko-vertical`（横排、竖排，带 ruby，全书一个 1.5MB 的章节），`neko-aozora`（同一文本，正文全在一个 `div` 里靠 `<br>` 分行，测大章节分块往里展开）。
