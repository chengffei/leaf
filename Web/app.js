import { makeBook } from './foliate/view.js'
import { EPUB } from './foliate/epub.js'
import { FootnoteHandler } from './foliate/footnotes.js'
import { Overlayer } from './foliate/overlayer.js'
import * as CFI from './foliate/epubcfi.js'
import { STRINGS } from './strings.js'
import { chunkSections } from './chunks.js'
import { relocateAnnotations } from './relocate.js'
import { makeReadAloud, SPEAK_KEY } from './readaloud.js'

// 书里的页面可以引用同源的 app.js；只在顶层页面里跑
if (window !== top) throw new Error('not the reader page')

const $ = s => document.querySelector(s)
const post = msg => window.webkit?.messageHandlers?.leaf?.postMessage(msg)
// Debug 构建才回报耗时（Swift 侧写进日志），正式版这个函数是空的
const perf = new URLSearchParams(location.search).has('debug')
  ? (name, t0, extra = {}) => post({ type: 'perf', name, ms: Math.round((performance.now() - t0) * 10) / 10, ...extra })
  : () => {}

// 注入书内 iframe 的样式：只给缺省值，不压过书本自带排版
const bookCSS = `
@namespace epub "http://www.idpf.org/2007/ops";
html {
  color-scheme: light dark;
  font-family: -apple-system, "PingFang SC", "Hiragino Sans GB", serif;
}
@media (prefers-color-scheme: dark) {
  a:link { color: #6cb4ff; }
  /* 书里写死的深色字（常见行内 color:rgb(0,0,0)）在深底上看不见，由 markDarkText 标记 */
  [data-leaf-dark]:not(a) { color: CanvasText !important; }
}
p, li, blockquote, dd {
  text-align: justify;
  widows: 2;
  orphans: 2;
}
/* 自动断词只对西文有用；中日韩文字不需要，关掉后 260KB 的中文章节排版快约 5%（598→571ms） */
html:not([data-leaf-cjk]) :is(p, li, blockquote, dd) {
  -webkit-hyphens: auto;
  hyphens: auto;
}
[align="left"] { text-align: left; }
[align="right"] { text-align: right; }
[align="center"] { text-align: center; }
pre { white-space: pre-wrap !important; }
/* 标题行高：书里大多不写，字体默认的行高太紧，折行后会贴住下划线 */
h1, h2, h3, h4, h5, h6 { line-height: 1.35 !important; }
/* 章首的「分页前断开」在 WebKit 多栏里变成断栏，每章前多出一整栏空白；只取消每段开头那一串元素的 */
body > :first-child,
body > :first-child > :first-child,
body > :first-child > :first-child > :first-child {
  break-before: auto !important;
  page-break-before: auto !important;
}
aside[epub|type~="endnote"], aside[epub|type~="footnote"],
aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
`

// 用户排版偏好：行距强制覆盖书本（否则很多书调了没反应），字体「原书」时不干预
// font 是内置的 sans/serif，或任意已安装字体的家族名（Swift 侧从 NSFontManager 取）
const FONTS = {
  sans: '-apple-system, "PingFang SC", sans-serif',
  serif: 'ui-serif, "New York", "Songti SC", serif',
  literata: '"Literata", "Songti SC", serif',
}
// Literata 随包在 Web/fonts（书页 iframe 与 leaf://app 同源，直接引用）；只在选了它时才声明
const fontURL = name => new URL(`fonts/${name}`, location.href).href
const LITERATA_FACES = ['normal', 'italic'].map(style => `@font-face {
  font-family: "Literata"; font-style: ${style}; font-weight: 200 900;
  src: url("${fontURL(style === 'italic' ? 'Literata-Italic.ttf' : 'Literata.ttf')}") format("truetype");
}`).join('\n')
const fontStack = font => font === 'original' ? '' : FONTS[font] ?? `"${font.replace(/["\\]/g, '')}", -apple-system, "PingFang SC", sans-serif`
// 日文、韩文书：内置的黑体 / 宋体栈写的是中文字体，假名和谚文会掉到别的字体；按文档语言换成本语言的系统字体
const CJK_FONTS = {
  ja: { sans: '-apple-system, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif', serif: '"Hiragino Mincho ProN", "Hiragino Mincho Pro", serif', literata: '"Literata", "Hiragino Mincho ProN", serif' },
  ko: { sans: '-apple-system, "Apple SD Gothic Neo", sans-serif', serif: '"AppleMyungjo", "Apple SD Gothic Neo", serif', literata: '"Literata", "AppleMyungjo", serif' },
}
const cjkFontCSS = font => Object.entries(CJK_FONTS).map(([lang, stacks]) => stacks[font]
  ? `html:lang(${lang}) body, html:lang(${lang}) body :not(pre):not(code):not(kbd):not(samp):not(tt) { font-family: ${stacks[font]} !important; }` : '').join('\n')
// 排版方向：原书不干预；横排、竖排强制。竖排用 vertical-rl（日文、中文竖排都是从右往左）
const WRITING_CSS = {
  horizontal: 'html, body { writing-mode: horizontal-tb !important; }',
  vertical: 'html, body { writing-mode: vertical-rl !important; text-orientation: mixed; }',
}
// 主题。浅色 / 深色由窗口外观决定（跟随系统 = 不动窗口外观），这里只补书页的底色：
// 深色：书里常写死 body{background:white}，配上 markDarkText 改白的字就整页看不见，底色一并压掉
// 米黄：浅色外观之上染底色；深灰到黑的字（markDarkText 标记）换成棕色，彩色强调不动
// 墨水屏：同米黄的做法，换成偏暖浅灰底、近黑字；链接和正文同色加下划线，像电子墨水屏那样只有灰阶
const SEPIA = { bg: '#f4ecd8', fg: '#5b4636', link: '#8a5a2b' }
const EINK = { bg: '#eceae4', fg: '#1f1f1f' }
const DARK_BG = '#1c1c1e'
const darkMedia = matchMedia('(prefers-color-scheme: dark)')
const effectiveTheme = () => prefs.theme === 'system' ? (darkMedia.matches ? 'dark' : 'light') : prefs.theme
const THEME_CSS = {
  light: '',
  dark: `
html { background-color: ${DARK_BG} !important; }
body { background-color: transparent !important; }
`,
  sepia: `
html { color-scheme: light !important; background-color: ${SEPIA.bg} !important; color: ${SEPIA.fg}; }
body { background-color: transparent !important; }
[data-leaf-dark]:not(a) { color: ${SEPIA.fg} !important; }
a:link { color: ${SEPIA.link}; }
`,
  eink: `
html { color-scheme: light !important; background-color: ${EINK.bg} !important; color: ${EINK.fg}; }
body { background-color: transparent !important; }
[data-leaf-dark]:not(a) { color: ${EINK.fg} !important; }
a:link, a:visited { color: ${EINK.fg} !important; text-decoration: underline; }
`,
}
// 字重：描边加粗，任何字体都生效（font-weight 只对可变字体有 5 级，还会抹平标题的原有粗细）
const WEIGHT_EM = [0, 0.012, 0.024, 0.036, 0.05]
const PARAGRAPH = { tight: '0.25em', loose: '1em' } // original = 不动
const LETTER = { tight: '-0.01em', loose: '0.05em' } // standard = 不动
const TEXT = 'p, li, blockquote, dd, dt, td, th'
const prefsCSS = ({ fontScale, lineHeight, font, weight, align, paragraphSpacing, letterSpacing, writing }) => `
${font === 'literata' ? LITERATA_FACES : ''}
${WRITING_CSS[writing] ?? ''}
html { font-size: ${fontScale * 100}% !important; }
p, li, blockquote, dd, dt, div, td, th { line-height: ${lineHeight} !important; }
${fontStack(font) ? `body, body :not(pre):not(code):not(kbd):not(samp):not(tt) {
  font-family: ${fontStack(font)} !important;
}
${cjkFontCSS(font)}` : ''}
${WEIGHT_EM[weight] ? `html { -webkit-text-stroke: ${WEIGHT_EM[weight]}em currentColor; }` : ''}
${align === 'left' ? `${TEXT} { text-align: left !important; }` : ''}
${PARAGRAPH[paragraphSpacing] ? `p { margin-top: ${PARAGRAPH[paragraphSpacing]} !important; margin-bottom: ${PARAGRAPH[paragraphSpacing]} !important; }` : ''}
${LETTER[letterSpacing] ? `body, ${TEXT}, span, div { letter-spacing: ${LETTER[letterSpacing]} !important; }` : ''}
${THEME_CSS[effectiveTheme()] ?? ''}
`
const query = new URLSearchParams(location.search)
const DEFAULT_PREFS = {
  fontScale: 1, lineHeight: 1.7, font: 'original', margin: 'standard',
  maxWidth: 680, columns: 'auto', theme: 'system',
  weight: 0, align: 'justify', paragraphSpacing: 'original', letterSpacing: 'standard', writing: 'book',
  overrideStyles: true,
}
let prefs = { ...DEFAULT_PREFS }
try { prefs = { ...prefs, ...JSON.parse(query.get('prefs') ?? '{}') } } catch {}
// 界面文案：键是英文原文，表与 Localizable.xcstrings 同源；%@ 依次替换
const L = STRINGS[prefs.lang] ?? STRINGS[prefs.lang?.split('-')[0]] ?? STRINGS.en
const t = (key, ...args) => { let i = 0; return (L[key] ?? STRINGS.en[key] ?? key).replace(/%@/g, () => String(args[i++] ?? '')) }
document.documentElement.lang = prefs.lang ?? 'en'
$('#chapter').title = t('Contents ⌘T')
$('#percent').title = t('Click to cycle: percent, location, time left in chapter, time left in book')
$('#scrub').title = t('Drag to jump')
$('#note-go').textContent = t('Go to note')
$('#goto-close').textContent = t('Cancel')
// 页边距三档：gap = 栏间距（也是左右留白，foliate 两侧各留一半），margin = 上下留白
const MARGINS = {
  narrow: { gap: '4%', margin: '24px' },
  standard: { gap: '7%', margin: '40px' },
  wide: { gap: '12%', margin: '56px' },
}
// 版心与分栏：foliate 的栏数 = min(max-column-count, ceil(宽度 / max-inline-size))，竖窗另有上限（上游写死 1，
// paginator.js 已打补丁开放为属性）。「双栏」在窄窗口里也要两栏，就把每栏上限压到半个窗口
// 值没变就不写：foliate 的 attributeChangedCallback 每次都会重排
const setAttr = (name, value) => {
  const r = view.renderer
  if (r?.setAttribute && r.getAttribute(name) !== value) r.setAttribute(name, value)
}
// 当前渲染出的章节是不是竖排（原书竖排，或设置强制）。没加载出章节时按设置判断
const isVertical = () => {
  if (prefs.writing === 'vertical') return true
  if (prefs.writing === 'horizontal') return false
  const doc = view.renderer?.getContents?.()?.[0]?.doc
  return Boolean(doc?.body && doc.defaultView.getComputedStyle(doc.body).writingMode.startsWith('vertical'))
}
const applyLayout = () => {
  const max = prefs.maxWidth > 0 ? prefs.maxWidth : 100000
  const { columns } = prefs
  // 竖排：行是竖的，「版心宽度」和「分栏」都变成了上下方向的限制，一律撑满、单栏（像纸书和 Kindle 日文书）
  if (isVertical()) {
    setAttr('max-column-count', '1')
    setAttr('max-column-count-portrait', '1')
    setAttr('max-inline-size', '100000px')
    return
  }
  setAttr('max-column-count', columns === 'single' ? '1' : '2')
  setAttr('max-column-count-portrait', columns === 'double' ? '2' : '1')
  setAttr('max-inline-size', `${columns === 'double' ? Math.min(max, Math.floor(innerWidth / 2)) : max}px`)
}
const applyStyles = () => {
  const { gap, margin } = MARGINS[prefs.margin] ?? MARGINS.standard
  document.documentElement.dataset.theme = effectiveTheme()
  setAttr('gap', gap)
  setAttr('margin', margin)
  applyLayout()
  view.renderer?.setStyles?.(bookCSS + prefsCSS(prefs))
  // 回报实际生效的排版，供日志验收；只有 Debug 构建（带 debug 参数）才量，正式版省掉每次的样式计算
  if (query.has('debug')) requestAnimationFrame(() => {
    const doc = view.renderer?.getContents?.()?.[0]?.doc
    const p = doc?.querySelector('p')
    const cs = p && doc.defaultView.getComputedStyle(p)
    const dark = doc?.defaultView.matchMedia('(prefers-color-scheme: dark)').matches
    post({ type: 'styled', ...prefs, width: innerWidth, lineHeightPx: cs?.lineHeight, fontSizePx: cs?.fontSize, fontFamily: cs?.fontFamily, color: cs?.color, dark, hostDark: matchMedia('(prefers-color-scheme: dark)').matches })
  })
}

// 「原书样式让位」（设置里默认开）：章节加载时改写书本自己的样式表和行内样式。
// 字号：px、pt 和 medium 这类绝对字号不随根字号缩放，字号设置对它们无效；换算成 rem（16px = 1rem），
// 原书的大小比例不变，又跟着字号设置走。颜色：去掉文字颜色和底色，交给主题（深色下的白底框、米黄下的灰字都是它们）。
// 带 !important 的不动：Leaf 自己注入的样式都带，书里极少用。只在加载时做一次，所以开关改了要重开页面
const ABSOLUTE_SIZE = { 'xx-small': 0.5625, 'x-small': 0.625, small: 0.8125, medium: 1, large: 1.125, 'x-large': 1.5, 'xx-large': 2, 'xxx-large': 3 }
const toRem = value => {
  const m = /^(-?[\d.]+)(px|pt)$/.exec(value)
  if (m) return `${+(m[1] / (m[2] === 'pt' ? 12 : 16)).toFixed(4)}rem`
  return ABSOLUTE_SIZE[value] ? `${ABSOLUTE_SIZE[value]}rem` : null
}
const overrideDeclarations = style => {
  if (style.getPropertyPriority('font-size') !== 'important') {
    const rem = toRem(style.getPropertyValue('font-size').trim())
    if (rem) style.setProperty('font-size', rem)
  }
  for (const prop of ['color', 'background-color']) {
    if (style.getPropertyValue(prop) && style.getPropertyPriority(prop) !== 'important') style.removeProperty(prop)
  }
  // background 简写里带图片的保留（花边、底纹图），只有纯色的才去掉
  const bg = style.getPropertyValue('background-image')
  if ((!bg || bg === 'none' || bg === 'initial') && style.getPropertyPriority('background-color') !== 'important') style.removeProperty('background')
}
const overrideRules = rules => {
  for (const rule of rules) {
    if (rule.style) overrideDeclarations(rule.style)
    if (rule.cssRules) overrideRules(rule.cssRules)
  }
}
const overrideBookStyles = doc => {
  if (!prefs.overrideStyles) return
  const t0 = performance.now()
  for (const sheet of doc.styleSheets) {
    try { overrideRules(sheet.cssRules) } catch {} // 跨源样式表读不到规则，跳过
  }
  for (const el of doc.querySelectorAll('[style]')) overrideDeclarations(el.style)
  for (const el of doc.querySelectorAll('font[color], [bgcolor]')) { el.removeAttribute('color'); el.removeAttribute('bgcolor') }
  perf('overrideStyles', t0)
}

// TXT 转出的 FB2（TextBook.swift）：长章节切出的续块不带标题，id 以 leaf-cont- 开头，不进目录
const dropContinuations = book => {
  const skip = new Set()
  for (let i = 0; ; i++) {
    const index = book.resolveHref?.(`#leaf-cont-${i}`)?.index
    if (index == null) break
    skip.add(index)
  }
  if (skip.size) book.toc = book.toc?.filter(item => !skip.has(Number(item.href)))
}

// 标记深灰到纯黑的字，深色模式下由 bookCSS 改成系统前景色；浅色模式规则不生效，原书颜色不变。
// 只认接近无彩色的：书里用来强调的红、蓝等颜色保留
// 先全部读完再统一写：边读边写会让每次 getComputedStyle 都重算一遍样式
const markDarkText = doc => {
  const win = doc.defaultView
  const dark = [...doc.body?.querySelectorAll('*') ?? []].filter(el => {
    const [r, g, b, a = 1] = win.getComputedStyle(el).color.match(/[\d.]+/g)?.map(Number) ?? []
    const gray = Math.max(r, g, b) - Math.min(r, g, b) < 40
    return a > 0 && gray && 0.2126 * r + 0.7152 * g + 0.0722 * b < 90
  })
  for (const el of dark) el.setAttribute('data-leaf-dark', '')
}

// 中日韩文字为主的章节打标记，排版时跳过自动断词。取前 2000 字判断，免得遍历整章
const markCJK = doc => {
  const sample = doc.body?.textContent.slice(0, 2000) ?? ''
  const cjk = sample.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0
  if (cjk > sample.replace(/\s/g, '').length / 3) doc.documentElement.setAttribute('data-leaf-cjk', '')
}

// 标题字号上限：不少转换书（如 Kindle 中文版）把标题设成正文的 2.5 倍，再叠加字号放大就一行放不下几个字。
// 超过正文 1.8 倍的压到 1.8 倍，用 rem 写，之后调字号仍按比例缩放；没超的不动
const HEADING_MAX = 1.8
const capHeadings = doc => {
  const win = doc.defaultView
  const px = el => parseFloat(win.getComputedStyle(el).fontSize)
  const text = [...doc.querySelectorAll('p')].find(p => p.textContent.trim().length > 20)
  const body = px(text ?? doc.body), root = px(doc.documentElement)
  if (!body || !root) return
  for (const h of doc.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (px(h) > body * HEADING_MAX) h.style.setProperty('font-size', `${(body * HEADING_MAX / root).toFixed(3)}rem`, 'important')
  }
}

const titleOf = x => !x ? '' : typeof x === 'string' ? x : Object.values(x)[0] ?? ''

const view = document.createElement('foliate-view')
document.body.prepend(view)
// 朗读：分句、高亮、翻页在 readaloud.js，发声在 Swift（ReadAloud.swift）
// 念到的那句：蓝色；墨水屏主题只有灰阶
const readAloud = makeReadAloud({ view, post, perf, color: () => effectiveTheme() === 'eink' ? '#6e6e6e' : '#0a84ff' })

// 开书时恢复的位置，读者动过才往回写：存的位置对不上（TXT 分章规则改过等）时会落到书首或别处，
// 一开书就写回去，原来的位置就没了
let holdPosition = query.has('cfi')
// 读者亲手翻页、跳转
const userMoved = () => {
  holdPosition = false
  readAloud.userMoved()
}

// 目录交给原生侧栏：嵌套树压平成带缩进层级的列表
const flatTOC = (items, depth = 0, out = []) => {
  for (const { label, href, subitems } of items ?? []) {
    out.push({ label: (label ?? '').trim(), href: href ?? '', depth })
    if (subitems?.length) flatTOC(subitems, depth + 1, out)
  }
  return out
}
// Swift 侧调用的入口
globalThis.leaf = {
  goTo(href) { jumpTo(href) },
  setPanelOpen(open) { panelOpen = open },
  // 设置里清除了阅读记录：内存里的速度样本也归零，否则下次翻页写回 localStorage
  resetSpeed() { speed = { bytes: 0, minutes: 0 }; store.set('leaf.readingSpeed', speed); if (lastLocation) renderProgress() },
  setPrefs(next) {
    const reopen = view.book && ((next.writing && next.writing !== prefs.writing)
      || ('overrideStyles' in next && next.overrideStyles !== prefs.overrideStyles))
    prefs = { ...prefs, ...next }
    // 排版方向和原书样式让位都只在章节加载时生效（foliate 据前者定分页方向），改了就让 Swift 带着当前位置重开页面
    if (reopen) return post({ type: 'reopen' })
    applyStyles()
  },
  back() { userMoved(); view.history.back() },
  forward() { userMoved(); view.history.forward() },
  prev() { turn(() => view.goLeft()) },
  next() { turn(() => view.goRight()) },
  search(query) { runFind(query) },
  findNext(step) { stepFind(step) },
  goToResult(i) { goToFindResult(i) },
  goToPrompt() { openGoTo() },
  setAnnotations(list) { setAnnotations(list) },
  removeAnnotation(id) { removeAnnotation(id) },
  showAnnotation(cfi) { jumpTo(cfi) },
  toggleBookmark() { toggleBookmark() },
  lookUpSelection() { lookUpSelection() },
  // 红绿灯与工具栏浮现时，右上角的书签角标让位
  setChromeVisible(visible) { $('#bookmark').classList.toggle('dim', visible) },
  readAloud,
  // 性能测试用（Debug 构建，启动参数 -LeafDebugSeed N）：全书搜「的」或「the」，每隔几处取一条做成高亮，前 b 条再各加一条书签
  async debugSeed(n, b) {
    const t0 = performance.now()
    const cfis = []
    for (const q of ['的', 'the']) {
      const gen = view.search({ query: q, matchCase: false, matchDiacritics: false, matchWholeWords: false, draw: Overlayer.highlight, drawOptions: { color: 'transparent' } })
      let i = 0
      for await (const r of gen) {
        if (r === 'done') break
        if (r.subitems) for (const { cfi, excerpt } of r.subitems) { if (i++ % 7 === 0) cfis.push({ cfi, text: `${excerpt.pre}${excerpt.match}${excerpt.post}`.trim(), chapter: r.label }); if (cfis.length >= n) break }
        if (cfis.length >= n) { gen.return(); break }
      }
      if (cfis.length >= n) break
    }
    view.clearSearch()
    const colors = Object.keys(HIGHLIGHT)
    for (const [i, { cfi, text, chapter }] of cfis.entries()) {
      const a = { id: newID(), kind: 'highlight', cfi, text, note: i % 5 === 0 ? `note ${i}` : '', color: colors[i % 4], chapter: (chapter ?? '').trim(), location: i, created: new Date().toISOString() }
      await resolveIndex(a)
      annots.set(cfi, a)
      postAnnot('add', a)
      if (i < b) {
        const bm = { ...a, id: newID(), kind: 'bookmark', cfi: CFI.collapse(cfi), note: '', color: '' } // 收成点 CFI，避开同键
        await resolveIndex(bm)
        annots.set(bm.cfi, bm)
        postAnnot('add', bm)
      }
    }
    postOrder()
    for (const a of annots.values()) if (a.kind === 'highlight' && loadedIndices().has(a.index)) addOverlay(a)
    perf('debugSeed', t0, { count: annots.size })
  },
}

// ---- 翻页输入：键盘 + 触控板（一次手势只翻一页） ----
// 用户亲手翻的页才计数：一次跳转本身会触发好几次 relocate，不能拿它数
let turnAt = 0 // 上次亲手翻页的时刻，relocate 时算一次翻页耗时
const turn = go => {
  turnAt = performance.now()
  pagesSinceJump++
  updateBack()
  lastTurn = { at: Date.now(), bytes: bytesAt(lastLocation) } // 给阅读速度采样
  userMoved()
  go()
}
const onKey = e => {
  if (!view.book || e.metaKey || e.ctrlKey || e.altKey) return
  const k = e.key
  if (k === 'Escape' && !$('#lightbox').hidden) return closeLightbox()
  if (k === 'Escape' && !$('#note').hidden) return closeNote()
  if (k === 'Escape' && !$('#annot').hidden) return closeAnnot()
  if (k === 'Escape' && !$('#sel').hidden) return closeSel()
  if (e.target.closest?.('#goto, #annot')) return // 跳转框、笔记框里打字不翻页
  if (k === 'Escape' && !$('#goto').hidden) return closeGoTo()
  if (k === 'Escape' && readAloud.active) return readAloud.stop()
  if (k === 'Escape') return post({ type: 'closeTOC' })
  if (k === 't') return post({ type: 'toggleTOC' })
  if (k === 'ArrowLeft') turn(pageLeft)
  else if (k === 'ArrowRight') turn(pageRight)
  else if (k === 'ArrowUp' || k === 'PageUp' || (k === ' ' && e.shiftKey)) turn(() => view.prev())
  else if (k === 'ArrowDown' || k === 'PageDown' || k === ' ') turn(() => view.next())
  else return
  e.preventDefault()
}

let wheelFired = false, wheelIdle
const onWheel = e => {
  if (!view.book || view.renderer?.getAttribute('flow') === 'scrolled' || !$('#lightbox').hidden) return
  e.preventDefault()
  clearTimeout(wheelIdle)
  wheelIdle = setTimeout(() => wheelFired = false, 180) // 惯性滚动结束才解锁
  const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY)
  const d = horizontal ? e.deltaX : e.deltaY
  if (wheelFired || Math.abs(d) < 8) return
  wheelFired = true
  if (horizontal) turn(() => d > 0 ? pageRight() : pageLeft())
  else turn(() => d > 0 ? view.next() : view.prev())
}
// 左右和前后的对应：从右往左的书（page-progression-direction 是 rtl）和竖排书，左边是下一页。
// 不用 foliate 的 goLeft / goRight：它只看书的 dir，强制竖排的横排书会反过来
const leftIsNext = () => view.book?.dir === 'rtl' || isVertical()
const pageLeft = () => leftIsNext() ? view.next() : view.prev()
const pageRight = () => leftIsNext() ? view.prev() : view.next()

// 书页在 iframe 里，点击坐标要加上 iframe 的偏移才是窗口坐标；注释卡片按它定位
let lastPoint = { x: innerWidth / 2, y: innerHeight / 2 }
const CHROME = '#note, #back, #goto, #status, #lightbox, #sel, #annot, #bookmark'
const windowPoint = e => {
  const frame = e.view?.frameElement?.getBoundingClientRect()
  return { x: e.clientX + (frame?.left ?? 0), y: e.clientY + (frame?.top ?? 0) }
}
// 点正文翻页，照 Kindle：左边一窄条上一页，其余地方都是下一页；拖选、点链接不算。
// 按阅读方向而不是左右：竖排、从右往左的书也是「左条 = 上一页」，和 Kindle 一致
// 这次点击是来收起东西的（注释卡片、选区、浮动面板），就只收起不翻页
// Mac 上双击选词：中间区域的单击要等一个双击间隔，第二下来了就取消翻页；两侧各 20% 立即翻
const BACK_ZONE = 0.2
const FORWARD_ZONE = 0.8
const DOUBLE_CLICK_MS = 250
let pendingTurn = null
let panelOpen = false
let dismissing = false
const listen = target => {
  target.addEventListener('keydown', onKey)
  target.addEventListener('mousedown', e => {
    if (e.target.closest?.(CHROME)) return // 点卡片里的按钮不算点正文
    lastPoint = windowPoint(e)
    dismissing = panelOpen || !$('#note').hidden || !$('#annot').hidden || !e.target.ownerDocument.getSelection()?.isCollapsed
    closeNote()
    closeAnnot()
    closeSel()
    post({ type: 'closeTOC' }) // 点正文 = 收起目录
  })
  // 书里的图有两种写法：<img>，或封面常用的 <svg><image xlink:href>；foliate 已把它们的地址换成 blob
  target.addEventListener('dblclick', e => {
    const el = e.target.closest?.('img, image')
    const src = el?.currentSrc || el?.src || el?.href?.baseVal
    if (src) openLightbox(src)
  })
  target.addEventListener('click', e => {
    clearTimeout(pendingTurn) // 双击的第二下：选词，不翻页（选中后下面的选区判断会先 return）
    if (e.button !== 0 || e.target.closest?.(`a, img, image, ${CHROME}`)) return
    if (!e.target.ownerDocument.getSelection()?.isCollapsed) return
    const hit = currentContent(e.target.ownerDocument)?.overlayer?.hitTest(e)[0]
    if (hit && hit !== SPEAK_KEY) return // 点在高亮上：弹卡片，不翻页（朗读的那句不算）
    const { x, y } = windowPoint(e)
    if (Math.hypot(x - lastPoint.x, y - lastPoint.y) > 4) return
    if (dismissing || e.detail > 1) return
    if (x < innerWidth * BACK_ZONE) turn(pageLeft)
    else if (x > innerWidth * FORWARD_ZONE) turn(pageRight)
    else pendingTurn = setTimeout(() => turn(() => view.next()), DOUBLE_CLICK_MS)
  })
  target.addEventListener('wheel', onWheel, { passive: false })
  // 松开鼠标时有选区就弹标注小条；键盘扩选（⇧方向键）也算
  target.addEventListener('mouseup', e => { if (!e.target.closest?.(CHROME)) setTimeout(() => showSelIfAny(e.target.ownerDocument), 0) })
  target.addEventListener('keyup', e => { if (e.shiftKey && e.key.startsWith('Arrow')) showSelIfAny(e.target.ownerDocument) })
}

// ---- 脚注：就地弹出，不离开当前页（识别交给 foliate 的 FootnoteHandler） ----
// 注释片段首尾的段落外边距会变成卡片里的空白，也让量出的高度偏小
const noteCSS = `
html, body { margin: 0 !important; padding: 0 !important; }
body > :first-child, body > :first-child > :first-child { margin-top: 0 !important; }
body > :last-child, body > :last-child > :last-child { margin-bottom: 0 !important; }
`
// 注释卡片的字号钉在正文的 0.9 倍：片段被单独拿出来渲染，脱离了原书给正文套的容器和 class，
// 会按根字号（含用户放大）显示，比正文大一圈、行距也没套上（11-02 Felix 报）。上下标仍按比例缩小
const NOTE_SCALE = 0.9
const mainTextPx = () => {
  const doc = view.renderer?.getContents?.()?.[0]?.doc
  const p = doc && [...doc.querySelectorAll('p')].find(p => p.textContent.trim().length > 20)
  return (p && parseFloat(doc.defaultView.getComputedStyle(p).fontSize)) || 16 * prefs.fontScale
}
const noteSizeCSS = () => `
body, body * { font-size: ${(mainTextPx() * NOTE_SCALE).toFixed(1)}px !important; line-height: 1.6 !important; }
body sup, body sub { font-size: 0.75em !important; line-height: 0 !important; }
`
const footnotes = new FootnoteHandler()
const closeNote = () => {
  if ($('#note').hidden) return
  $('#note').hidden = true
  $('#note').style.visibility = ''
  $('#note-body').replaceChildren()
}
footnotes.addEventListener('before-render', e => {
  const note = e.detail.view
  // 必须先挂进页面：iframe 不在文档里就没有 contentDocument，排版会报错。先隐形，排好再显示
  $('#note-body').replaceChildren(note)
  $('#note').style.visibility = 'hidden'
  $('#note').hidden = false
  layoutNote(innerHeight)
  note.renderer.setAttribute('flow', 'scrolled')
  note.renderer.setAttribute('margin', '0px')
  note.renderer.setAttribute('gap', '0%')
  note.renderer.setStyles(bookCSS + prefsCSS(prefs) + noteCSS + noteSizeCSS())
  note.addEventListener('load', e => {
    markDarkText(e.detail.doc)
    e.detail.doc.addEventListener('keydown', e => e.key === 'Escape' && closeNote())
  })
  // 注释里的链接（如「见第 3 章」）在主视图打开
  note.addEventListener('link', e => {
    e.preventDefault()
    closeNote()
    jumpTo(e.detail.href)
  })
  note.addEventListener('external-link', e => {
    e.preventDefault()
    post({ type: 'link', href: e.detail.a.href })
  })
})
footnotes.addEventListener('render', e => {
  const { view: note, href, hidden } = e.detail
  // 藏在正文里的脚注（aside）跳过去也看不见，不给「前往」
  $('#note-go').hidden = hidden
  $('#note-go').onclick = () => { closeNote(); jumpTo(href) }
  // 内容排好后按实际高度收紧卡片，再显示
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const doc = note.renderer?.getContents?.()?.[0]?.doc
    layoutNote(Math.ceil(doc?.body?.getBoundingClientRect().height ?? 0) + 2 || 120)
    $('#note').style.visibility = ''
  }))
})
const layoutNote = (contentHeight = 120) => {
  const box = $('#note')
  const width = Math.min(440, innerWidth - 32)
  const extra = $('#note-go').hidden ? 0 : 32
  const height = Math.min(contentHeight, innerHeight * 0.45)
  $('#note-body').style.height = `${height}px`
  const total = height + extra + 32 // 上下内边距
  const x = Math.min(Math.max(lastPoint.x - width / 2, 16), innerWidth - width - 16)
  const below = lastPoint.y + 18 + total < innerHeight - 40
  const y = below ? lastPoint.y + 18 : Math.max(16, lastPoint.y - 18 - total)
  Object.assign(box.style, { left: `${x}px`, top: `${y}px`, width: `${width}px` })
}
addEventListener('resize', closeNote)

// ---- 跳转与返回：链接、目录跳过去之后，底部给一个「返回」 ----
// foliate 每次跳转压一条历史，翻页只改写当前那条，所以返回的是跳走前实际读到的位置
const BACK_PAGES = 3 // 在新位置连翻几页就当作接着读下去了，收起提示（⌘[ 仍可用）
let backLabel = null, pagesSinceJump = 0
const jumpTo = href => {
  backLabel = view.lastLocation?.tocItem?.label?.trim() || t('where you were')
  pagesSinceJump = 0
  userMoved()
  return view.goTo(href).catch(e => post({ type: 'error', message: String(e) }))
}
const updateBack = () => {
  const back = $('#back')
  const show = backLabel && view.history.canGoBack && pagesSinceJump < BACK_PAGES
  back.hidden = !show
  if (show) back.textContent = t('Back to “%@”', backLabel)
}
$('#back').addEventListener('click', () => {
  backLabel = null
  userMoved()
  view.history.back()
})
// ---- 查找：输入框和结果列表在原生面板里，这里只管搜、画高亮、跳 ----
// view.search() 是异步生成器，整本逐节扫；换关键词用 run 计数器作废旧搜索
// 结果只推新增的那段（offset 起），跳到第几处只推序号：常用字一搜上万处，每次整表重推会卡住原生列表
// 最多 MAX_HITS 处，和 PDF 一致；再多列表没法看，整本扫完也要好几秒
const MAX_HITS = 500
const find = { query: '', results: [], index: -1, run: 0, sent: 0, truncated: false }
const postFind = (status) => {
  const offset = find.sent
  find.sent = find.results.length
  post({
    type: 'search', query: find.query, status, index: find.index, offset, truncated: find.truncated,
    results: find.results.slice(offset).map(({ cfi, label, excerpt }) => ({ cfi, label, ...excerpt })),
  })
}
const closeFind = () => {
  find.run++
  find.query = ''
  find.results = []
  find.index = -1
  find.sent = 0
  find.truncated = false
  view.clearSearch()
}
const runFind = async query => {
  const run = ++find.run
  find.query = query
  find.results = []
  find.index = -1
  find.sent = 0
  find.truncated = false
  view.clearSearch()
  if (!query) return postFind('idle')
  postFind('searching')
  const gen = view.search({
    query, matchCase: false, matchDiacritics: false, matchWholeWords: false,
    draw: Overlayer.highlight, drawOptions: { color: '#ffd60a' },
  })
  let first = true, lastPost = 0
  for await (const r of gen) {
    if (run !== find.run) return gen.return()
    if (r === 'done') break
    if (r.subitems) {
      find.results.push(...r.subitems.slice(0, MAX_HITS - find.results.length)
        .map(({ cfi, excerpt }) => ({ cfi, label: r.label, excerpt })))
      if (first) { first = false; stepFind(1) } // 第一处命中立刻跳过去，不等整本搜完
      else if (Date.now() - lastPost > 150) { lastPost = Date.now(); postFind('searching') }
      if (find.results.length >= MAX_HITS) { find.truncated = true; break } // break 会关掉生成器，停止扫描
    }
  }
  postFind('done')
}
const goToFindResult = i => {
  const n = find.results.length
  if (!n) return
  find.index = ((i % n) + n) % n
  postFind(find.run && find.index >= 0 ? 'done' : 'idle')
  userMoved()
  view.goTo(find.results[find.index].cfi).catch(e => post({ type: 'error', message: String(e) }))
}
const stepFind = step => goToFindResult(find.index + step)

// ---- 跳转：⌘L 弹小条，输入百分比或位置号；状态行悬停出现滑杆，拖动按比例跳 ----
const openGoTo = () => {
  if (!view.book) return
  $('#goto').hidden = false
  const input = $('#goto-input')
  input.value = ''
  const total = lastLocation?.location?.total ?? 0
  input.placeholder = total && progressMode === 'location' ? t('Location 1 to %@, or a percentage like 50%', total)
    : total > 100 ? t('Percent, or location 101 to %@', total) : t('Percent')
  input.focus()
}
const closeGoTo = () => {
  $('#goto').hidden = true
  view.renderer?.getContents?.()?.[0]?.doc?.defaultView?.focus()
}
const jumpToFraction = f => {
  backLabel = view.lastLocation?.tocItem?.label?.trim() || t('where you were')
  pagesSinceJump = 0
  userMoved()
  return view.goToFraction(Math.min(Math.max(f, 0), 1)).catch(e => post({ type: 'error', message: String(e) }))
}
$('#goto-input').addEventListener('keydown', e => {
  if (e.key === 'Escape') return closeGoTo()
  if (e.key !== 'Enter') return
  e.preventDefault()
  const raw = e.target.value.trim()
  const n = parseFloat(raw)
  if (Number.isNaN(n)) return
  // 带 % 是百分比，超过 100 是位置号；100 以内两可，看右下角：正显示位置就当位置号，否则当百分比
  const total = lastLocation?.location?.total ?? 0
  const isLocation = !/[%％]$/.test(raw) && (n > 100 || total && progressMode === 'location')
  const f = !isLocation ? n / 100 : total ? n / total : NaN
  if (Number.isNaN(f)) return
  closeGoTo()
  jumpToFraction(f)
})
$('#goto-close').addEventListener('click', closeGoTo)
const scrub = $('#scrub')
scrub.addEventListener('input', () => { $('#percent').textContent = `${Math.round(scrub.value / 10)}%`; flashStatus() })
scrub.addEventListener('change', () => jumpToFraction(scrub.value / 1000))

// ---- 图片放大：双击书里的图片，全窗预览 ----
const openLightbox = src => {
  $('#lightbox img').src = src
  $('#lightbox').hidden = false
}
const closeLightbox = () => {
  $('#lightbox').hidden = true
  $('#lightbox img').removeAttribute('src')
}
$('#lightbox').addEventListener('click', closeLightbox)
listen(document)

let statusTimer
const flashStatus = () => {
  $('#status').classList.add('show')
  clearTimeout(statusTimer)
  statusTimer = setTimeout(() => $('#status').classList.remove('show'), 2000)
}

// ---- 进度指示：右下角点按循环 百分比 / 位置 / 本章剩余 / 全书剩余（Kindle 左下角那套） ----
// 剩余时间按本人翻页速度估：每次亲手翻页到下一次 relocate 的间隔与推进的字节数累计成速度，
// 太短（误触）或太长（走神）的间隔不算。速度和当前模式存 localStorage，所有书共用
const MODES = ['percent', 'location', 'chapter', 'book']
const SIZE_PER_LOC = 1500 // 与 view.js 里 SectionProgress 的参数一致：一个「位置」= 1500 字节
const DEFAULT_SPEED = 1600 // foliate 默认的每分钟字节数，样本不够时用
const MIN_SAMPLE_MINUTES = 3
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} },
}
let progressMode = MODES.includes(store.get('leaf.progressMode')) ? store.get('leaf.progressMode') : 'percent'
let speed = store.get('leaf.readingSpeed', { bytes: 0, minutes: 0 })
let lastTurn = null // { at, bytes }：上次亲手翻页的时刻与当时读到的字节位置
let lastLocation = null
const bytesAt = loc => (loc?.fraction ?? 0) * (loc?.location?.total ?? 0) * SIZE_PER_LOC
const sampleSpeed = loc => {
  const bytes = bytesAt(loc)
  if (lastTurn) {
    const minutes = (Date.now() - lastTurn.at) / 60000
    const advanced = bytes - lastTurn.bytes
    if (minutes >= 2 / 60 && minutes <= 5 && advanced > 0) {
      speed = { bytes: speed.bytes + advanced, minutes: speed.minutes + minutes }
      if (speed.minutes > 120) speed = { bytes: speed.bytes / 2, minutes: speed.minutes / 2 } // 旧样本慢慢淡出
      store.set('leaf.readingSpeed', speed)
    }
  }
  lastTurn = null
}
const bytesPerMinute = () => speed.minutes >= MIN_SAMPLE_MINUTES ? speed.bytes / speed.minutes : DEFAULT_SPEED
const fmtMinutes = m => {
  if (m < 1) return t('Less than a minute')
  const h = Math.floor(m / 60), r = Math.round(m % 60)
  if (!h) return t('%@ min', Math.round(m))
  return r ? t('%@ h %@ min', h, r) : t('%@ h', h)
}
const progressText = loc => {
  if (!loc) return ''
  const learning = speed.minutes < MIN_SAMPLE_MINUTES
  // foliate 的 time 按 DEFAULT_SPEED 算，换成剩余字节再除以本人速度
  const left = t => fmtMinutes((t ?? 0) * DEFAULT_SPEED / bytesPerMinute())
  switch (progressMode) {
    case 'location': return loc.location ? t('Location %@ of %@', loc.location.current, loc.location.total) : `${Math.round((loc.fraction ?? 0) * 100)}%`
    case 'chapter': return learning ? t('Chapter: calculating') : t('%@ left in chapter', left(loc.time?.section))
    case 'book': return learning ? t('Book: calculating') : t('%@ left in book', left(loc.time?.total))
    default: return `${Math.round((loc.fraction ?? 0) * 100)}%`
  }
}
const renderProgress = () => { $('#percent').textContent = progressText(lastLocation) }
$('#chapter').addEventListener('click', () => post({ type: 'toggleTOC' })) // 左下角章名 = 目录开关
$('#percent').addEventListener('click', () => {
  progressMode = MODES[(MODES.indexOf(progressMode) + 1) % MODES.length]
  store.set('leaf.progressMode', progressMode)
  renderProgress()
  flashStatus()
})

// ---- DRM ----
// foliate 遇到不认识的加密只打一条警告，照样渲染，书页是乱码或空白。开书前先查，查到就直说
class DRMError extends Error {}
// 字体混淆不是 DRM，正常书里常见
const FONT_OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']

// MOBI、AZW3：PDB 头 60 起是类型与创建者，78 起是第一条记录的偏移；记录 0 的第 12 字节是 PalmDOC 加密类型
const checkMOBI = async file => {
  const head = new DataView(await file.slice(0, 86).arrayBuffer())
  if (head.byteLength < 86) return
  const type = new TextDecoder().decode(new Uint8Array(head.buffer, 60, 8))
  if (type !== 'BOOKMOBI' && type !== 'TEXtREAd') return
  const record0 = head.getUint32(78)
  const enc = new DataView(await file.slice(record0 + 12, record0 + 14).arrayBuffer())
  if (enc.byteLength === 2 && enc.getUint16(0) !== 0) throw new DRMError()
}

// EPUB：Adobe 带 rights.xml，Apple 带 sinf.xml；encryption.xml 里出现字体混淆以外的算法也算
const checkEPUB = async book => {
  // zip 里没有这个文件时 loadText 直接返回 null，不是 Promise
  const read = async name => { try { return await book.loadText(name) } catch { return null } }
  if (await read('META-INF/rights.xml') || await read('META-INF/sinf.xml')) throw new DRMError()
  const xml = await read('META-INF/encryption.xml')
  if (!xml) return
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const algorithms = [...doc.getElementsByTagNameNS('*', 'EncryptionMethod')].map(el => el.getAttribute('Algorithm'))
  if (algorithms.some(a => !FONT_OBFUSCATION.includes(a))) throw new DRMError()
}

// 和 foliate 的 fetchFile 一样：文件名取网址路径，foliate 靠它认 FB2、FBZ、CBZ
const fetchBook = async url => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return new File([await res.blob()], new URL(res.url).pathname)
}

// ---- 标注：高亮、笔记、书签 ----
// 按 CFI 存：foliate 的 addAnnotation 用 value（CFI）当画层的键，也用它定位。同一段选两次只留一条。
// Swift 侧按书的内容哈希存 JSON；这里只管画、弹小条、回报
const HIGHLIGHT = { yellow: '#ffd60a', green: '#30d158', blue: '#64d2ff', pink: '#ff6482' }
const annots = new Map() // cfi → { id, kind, cfi, text, note, color, chapter, location, created, index }
// Swift 的 uuidString 是大写，删除和排序都按字符串比，这里也用大写
const newID = () => crypto.randomUUID().toUpperCase()
const byId = id => [...annots.values()].find(a => a.id === id)
const postAnnot = (action, a) => {
  const { index, point, ...item } = a
  post({ type: 'annotation', action, item })
}
const postOrder = () => post({ type: 'order', ids: [...annots.values()].sort((a, b) => CFI.compare(a.cfi, b.cfi)).map(a => a.id) })
// 大章节分块后 resolveCFI 返回 Promise（要先解析原章节才知道落在哪一块），所以这里是异步的
const resolveIndex = async a => { try { a.index = (await view.resolveNavigation(a.cfi))?.index ?? -1 } catch { a.index = -1 } }
// foliate 用 value 字段当 CFI；只把画图要用的几项传过去
const addOverlay = a => view.addAnnotation({ value: a.cfi, kind: a.kind, color: a.color })
const removeOverlay = a => view.deleteAnnotation({ value: a.cfi })
const loadedIndices = () => new Set(view.renderer?.getContents?.().map(c => c.index) ?? [])
view.addEventListener('draw-annotation', e => {
  const { draw, annotation } = e.detail
  if (annotation.kind === 'highlight') draw(Overlayer.highlight, { color: HIGHLIGHT[annotation.color] ?? HIGHLIGHT.yellow })
})
// 每节的画层是翻到那一节才建的：建好时把属于它的高亮画上
view.addEventListener('create-overlay', e => {
  const t0 = performance.now()
  const jobs = []
  for (const a of annots.values()) if (a.kind === 'highlight' && a.index === e.detail.index) jobs.push(addOverlay(a))
  if (jobs.length) Promise.all(jobs).then(() => perf('createOverlay', t0, { index: e.detail.index, drawn: jobs.length }))
})
let annotsRun = 0
const setAnnotations = async list => {
  const t0 = performance.now()
  const old = [...annots.values()]
  const run = ++annotsRun
  if (query.has('text') && list?.length) {
    const moved = await relocateAnnotations(view, list)
    if (run !== annotsRun) return // 等的时候又推来了新的一份
    if (moved.length) post({ type: 'relocated', items: moved.map(({ id, cfi, chapter }) => ({ id, cfi, chapter })) })
    perf('relocateAnnotations', t0, { count: list.length, moved: moved.length })
  }
  // 等完再换掉旧的：笔记卡片可能开着，先清空的话，等的时候敲的字找不到自己那条
  for (const a of old) {
    if (a.kind === 'highlight' && loadedIndices().has(a.index)) removeOverlay(a)
    annots.delete(a.cfi)
  }
  for (const a of list ?? []) annots.set(a.cfi, a)
  await Promise.all([...annots.values()].map(resolveIndex))
  // 解析期间可能已经建好了当前节的画层（create-overlay 那时还不知道 index），这里补画
  const loaded = loadedIndices()
  for (const a of annots.values()) if (a.kind === 'highlight' && loaded.has(a.index)) addOverlay(a)
  perf('setAnnotations', t0, { count: annots.size })
  updateBookmark()
}
const removeAnnotation = id => {
  const a = byId(id)
  if (!a) return
  if (a.kind === 'highlight' && loadedIndices().has(a.index)) removeOverlay(a)
  annots.delete(a.cfi)
  if (!$('#annot').hidden && $('#annot').dataset.id === id) closeAnnot()
  updateBookmark()
}
const currentContent = doc => view.renderer?.getContents?.().find(c => c.doc === doc)
const stripHTML = html => { const d = new DOMParser().parseFromString(html ?? '', 'text/html'); return d.body.textContent.replace(/\s+/g, ' ').trim() }

// 选区小条：四个颜色点、笔记、拷贝、查词
let selDoc = null // 小条对应的那一节
const closeSel = () => { $('#sel').hidden = true; selDoc = null }
const selRect = doc => {
  const sel = doc.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const rects = sel.getRangeAt(0).getClientRects()
  const r = rects[rects.length - 1] ?? sel.getRangeAt(0).getBoundingClientRect()
  const frame = doc.defaultView.frameElement?.getBoundingClientRect()
  return { left: r.left + (frame?.left ?? 0), right: r.right + (frame?.left ?? 0), top: r.top + (frame?.top ?? 0), bottom: r.bottom + (frame?.top ?? 0) }
}
const showSelIfAny = doc => {
  const rect = selRect(doc)
  if (!rect || !currentContent(doc)) return closeSel()
  selDoc = doc
  const bar = $('#sel')
  bar.hidden = false
  const w = bar.offsetWidth, h = bar.offsetHeight
  const x = Math.min(Math.max(rect.right - w / 2, 8), innerWidth - w - 8)
  const below = rect.bottom + 8 + h < innerHeight - 40
  Object.assign(bar.style, { left: `${x}px`, top: `${below ? rect.bottom + 8 : Math.max(8, rect.top - 8 - h)}px` })
}
const selectionText = doc => doc.getSelection()?.toString().replace(/\s+/g, ' ').trim() ?? ''
const makeHighlight = async (color, withNote) => {
  const doc = selDoc
  const content = doc && currentContent(doc)
  const sel = doc?.getSelection()
  if (!content || !sel || sel.isCollapsed) return closeSel()
  const range = sel.getRangeAt(0)
  const cfi = view.getCFI(content.index, range)
  const text = selectionText(doc)
  sel.removeAllRanges()
  closeSel()
  if (!text) return
  let a = annots.get(cfi)
  const existed = Boolean(a)
  if (a) { a.color = color; removeOverlay(a) }
  else {
    a = { id: newID(), kind: 'highlight', cfi, text, note: '', color, chapter: '', location: lastLocation?.location?.current ?? 0, created: new Date().toISOString(), index: content.index }
    annots.set(cfi, a)
  }
  const { label } = await addOverlay(a) ?? {}
  a.chapter = (label ?? view.lastLocation?.tocItem?.label ?? '').trim()
  postAnnot(existed ? 'update' : 'add', a)
  postOrder()
  if (withNote) openAnnot(a, selRect(doc) ?? null, true)
}
for (const dot of $('#sel').querySelectorAll('[data-color]')) {
  dot.style.background = HIGHLIGHT[dot.dataset.color]
  dot.title = t(dot.dataset.color[0].toUpperCase() + dot.dataset.color.slice(1))
  dot.addEventListener('click', () => makeHighlight(dot.dataset.color, false))
}
$('#sel-note').textContent = t('Note')
$('#sel-note').addEventListener('click', () => makeHighlight('yellow', true))
$('#sel-copy').textContent = t('Copy')
$('#sel-copy').addEventListener('click', () => { if (selDoc) post({ type: 'copy', text: selectionText(selDoc) }); closeSel() })
$('#sel-lookup').textContent = t('Look Up')
$('#sel-lookup').addEventListener('click', () => lookUpSelection())
// 系统词典：回报选中的词和选区左下角，Swift 弹 showDefinition
const lookUpSelection = () => {
  const doc = selDoc ?? view.renderer?.getContents?.().map(c => c.doc).find(d => !d.getSelection()?.isCollapsed)
  const rect = doc && selRect(doc)
  const text = doc && selectionText(doc)
  if (!rect || !text) return
  post({ type: 'lookup', text, x: rect.left, y: rect.bottom })
}

// 标注卡片：点高亮弹出，改颜色、写笔记、拷贝、删除
const closeAnnot = () => {
  const card = $('#annot')
  if (card.hidden) return
  saveNote()
  card.hidden = true
  delete card.dataset.id
}
const saveNote = () => {
  const a = byId($('#annot').dataset.id)
  if (!a) return
  const note = $('#annot-note').value.trim()
  if (note === a.note) return
  a.note = note
  postAnnot('update', a)
}
const openAnnot = (a, rect, focusNote) => {
  const card = $('#annot')
  if (!card.hidden && card.dataset.id !== a.id) saveNote()
  card.dataset.id = a.id
  card.hidden = false
  $('#annot-note').value = a.note
  for (const dot of card.querySelectorAll('[data-color]')) dot.classList.toggle('on', dot.dataset.color === a.color)
  const w = card.offsetWidth, h = card.offsetHeight
  const anchor = rect ?? { left: lastPoint.x, right: lastPoint.x, top: lastPoint.y, bottom: lastPoint.y }
  const x = Math.min(Math.max((anchor.left + anchor.right) / 2 - w / 2, 16), innerWidth - w - 16)
  const below = anchor.bottom + 10 + h < innerHeight - 40
  Object.assign(card.style, { left: `${x}px`, top: `${below ? anchor.bottom + 10 : Math.max(16, anchor.top - 10 - h)}px` })
  if (focusNote) $('#annot-note').focus()
}
view.addEventListener('show-annotation', e => {
  const a = annots.get(e.detail.value)
  if (!a) return
  e.detail.range?.startContainer?.ownerDocument?.getSelection()?.removeAllRanges() // 点击时顺带选中的一小段清掉
  const rects = e.detail.range?.getClientRects?.()
  const r = rects?.[rects.length - 1]
  const frame = currentContent(e.detail.range?.startContainer?.ownerDocument)?.doc.defaultView.frameElement?.getBoundingClientRect()
  // 打开就把光标放进笔记框：不然按键会落到正文上翻页
  openAnnot(a, r ? { left: r.left + (frame?.left ?? 0), right: r.right + (frame?.left ?? 0), top: r.top + (frame?.top ?? 0), bottom: r.bottom + (frame?.top ?? 0) } : null, true)
})
for (const dot of $('#annot').querySelectorAll('[data-color]')) {
  dot.style.background = HIGHLIGHT[dot.dataset.color]
  dot.title = t(dot.dataset.color[0].toUpperCase() + dot.dataset.color.slice(1))
  dot.addEventListener('click', () => {
    const a = byId($('#annot').dataset.id)
    if (!a || a.color === dot.dataset.color) return
    removeOverlay(a)
    a.color = dot.dataset.color
    addOverlay(a)
    postAnnot('update', a)
    for (const d of $('#annot').querySelectorAll('[data-color]')) d.classList.toggle('on', d === dot)
  })
}
$('#annot-note').placeholder = t('Add a note')
$('#annot-note').addEventListener('input', saveNote) // 每敲一个字就交给 Swift，写盘的节奏由它定；关窗、退出时不会丢
$('#annot-note').addEventListener('blur', saveNote)
$('#annot-note').addEventListener('keydown', e => { if (e.key === 'Enter' && e.metaKey) { e.preventDefault(); closeAnnot() } })
$('#annot-copy').textContent = t('Copy')
$('#annot-copy').addEventListener('click', () => { const a = byId($('#annot').dataset.id); if (a) post({ type: 'copy', text: a.text }) })
$('#annot-delete').textContent = t('Delete')
$('#annot-delete').addEventListener('click', () => {
  const a = byId($('#annot').dataset.id)
  if (!a) return
  $('#annot').hidden = true // 先关，免得 closeAnnot 把空笔记存回去
  delete $('#annot').dataset.id
  removeAnnotation(a.id)
  postAnnot('remove', a)
})
addEventListener('resize', () => { closeAnnot(); closeSel() })

// 书签：⌘D 给当页加一条，再按移除；右上角的角标表示当页有书签
const pageText = () => (view.lastLocation?.range?.toString() ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
const bookmarkOnPage = async () => {
  const loc = view.lastLocation
  if (!loc?.range) return null
  const content = currentContent(loc.range.startContainer.ownerDocument)
  if (!content) return null
  // 先按缓存的 index 筛，只解析落在当前节的书签
  for (const a of annots.values()) {
    if (a.kind !== 'bookmark' || a.index !== content.index) continue
    try {
      // 同一节内每次翻页都要比一遍，解析结果按文档缓存，换节再解析
      if (a.point?.doc !== content.doc) {
        const { anchor } = await view.resolveNavigation(a.cfi) ?? {}
        const r = anchor(content.doc)
        a.point = { doc: content.doc, node: r.startContainer ?? r, offset: r.startOffset ?? 0 }
      }
      const pt = content.doc.createRange()
      pt.setStart(a.point.node, a.point.offset)
      pt.collapse(true)
      // 页首 ≤ 书签点 < 页尾：isPointInRange 把页尾也算在内，上一页会误判
      if (loc.range.compareBoundaryPoints(Range.START_TO_START, pt) <= 0 && loc.range.compareBoundaryPoints(Range.START_TO_END, pt) > 0) return a
    } catch {}
  }
  return null
}
const updateBookmark = async () => {
  const t0 = performance.now()
  const on = Boolean(await bookmarkOnPage())
  perf('updateBookmark', t0)
  $('#bookmark').hidden = !on
  post({ type: 'bookmarked', value: on })
}
const toggleBookmark = async () => {
  const existing = await bookmarkOnPage()
  if (existing) {
    annots.delete(existing.cfi)
    postAnnot('remove', existing)
  } else {
    const loc = view.lastLocation
    if (!loc?.cfi) return
    const a = { id: newID(), kind: 'bookmark', cfi: loc.cfi, text: pageText(), note: '', color: '', chapter: (loc.tocItem?.label ?? '').trim(), location: loc.location?.current ?? 0, created: new Date().toISOString() }
    await resolveIndex(a)
    annots.set(a.cfi, a)
    postAnnot('add', a)
    postOrder()
  }
  updateBookmark()
  flashStatus()
}
$('#bookmark').title = t('Bookmarked. Press ⌘D to remove.')
$('#bookmark').addEventListener('click', toggleBookmark)

// ---- 打开 ----
try {
  // FB2、FBZ、CBZ 只能靠扩展名认出来，网址带上扩展名
  const format = query.get('format')
  const file = await fetchBook(`leaf://app/book${format ? `.${format}` : ''}`)
  await checkMOBI(file)
  const opened = await makeBook(file)
  if (opened instanceof EPUB) await checkEPUB(opened)
  if (format === 'cbz') opened.metadata.title = query.get('title') // 漫画没有元数据，foliate 拿文件名当标题
  if (format === 'fb2') dropContinuations(opened)
  chunkSections(opened)
  await view.open(opened)
  const { book } = view
  const title = titleOf(book.metadata?.title) || t('Untitled')
  const author = [book.metadata?.author].flat()
    .map(a => typeof a === 'string' ? a : titleOf(a?.name)).filter(Boolean).join('、')
  post({ type: 'meta', title, author, description: stripHTML(titleOf(book.metadata?.description)) })

  view.addEventListener('load', e => {
    listen(e.detail.doc)
    // 章节加载后才知道原书是不是竖排：版心和分栏要按竖排重设；进度滑杆跟着阅读方向
    applyLayout()
    scrub.style.direction = leftIsNext() ? 'rtl' : 'ltr'
    overrideBookStyles(e.detail.doc)
    markCJK(e.detail.doc)
    markDarkText(e.detail.doc)
    capHeadings(e.detail.doc)
  })
  view.addEventListener('relocate', e => {
    closeNote()
    flashStatus()
    const { cfi, fraction, tocItem } = e.detail
    sampleSpeed(e.detail)
    lastLocation = e.detail
    $('#chapter').textContent = tocItem?.label ?? ''
    scrub.value = Math.round((fraction ?? 0) * 1000)
    renderProgress()
    closeSel()
    if (turnAt) { perf('turn', turnAt); turnAt = 0 }
    updateBookmark()
    readAloud.relocated()
    if (readAloud.active) holdPosition = false // 朗读自己翻的页也算读到了
    post({ type: 'relocate', cfi: holdPosition ? null : cfi, fraction, tocHref: tocItem?.href ?? null })
  })
  view.addEventListener('link', e => {
    const shown = footnotes.handle(view.book, e)
    if (shown) {
      shown.catch(err => { console.warn('脚注解析失败，改为跳转', err); jumpTo(e.detail.href) })
      return
    }
    e.preventDefault() // 普通书内链接也走 jumpTo，好给「返回」
    jumpTo(e.detail.href)
  })
  view.history.addEventListener('index-change', () => {
    if (!view.history.canGoBack) backLabel = null
    updateBack()
    post({ type: 'history', back: view.history.canGoBack, forward: view.history.canGoForward })
  })
  view.addEventListener('external-link', e => {
    e.preventDefault()
    post({ type: 'link', href: e.detail.a.href })
  })

  applyStyles()
  addEventListener('resize', () => { if (prefs.columns === 'double') applyLayout() })
  darkMedia.addEventListener('change', applyStyles) // 跟随系统时，系统切换外观要重算底色

  post({ type: 'toc', items: flatTOC(book.toc) })

  const cfi = query.get('cfi')
  const firstSection = () => view.goTo(Math.max(0, book.sections.findIndex(s => s.linear !== 'no')))
  try {
    await view.init({ lastLocation: cfi || null, showTextStart: true })
  } catch (e) {
    // 存的位置对不上这本书现在的结构（TXT 分章规则改过、书文件被换过）时 foliate 会抛错；
    // 不该因此整本打不开，记一笔再从头开
    if (!cfi) throw e
    post({ type: 'error', message: `saved position unusable, opening at start: ${e?.message ?? e}` })
    await firstSection()
  }
  // 存的位置失效、或书里的「正文起点」解析不了时 foliate 会静默留白，退回第一节
  if (!view.lastLocation) await firstSection()
  post({
    type: 'ready',
    title,
    format: book.constructor?.name ?? '',
    sections: book.sections?.length ?? 0,
    toc: book.toc?.length ?? 0,
    restored: Boolean(cfi),
    rendered: Boolean(view.lastLocation),
  })
} catch (e) {
  $('#error').hidden = false
  $('#error').textContent = e instanceof DRMError
    ? `${t('Can’t open this book')}\n\n${t('This book is protected by DRM. Leaf can only open DRM-free books.')}`
    : `${t('Can’t open this book')}\n\n${e?.message ?? e}`
  post({ type: 'error', message: `${e?.name}: ${e?.message}\n${e?.stack}` })
}
