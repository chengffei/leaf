// 朗读：把当前页起的正文一句一句交给 Swift 的 AVSpeechSynthesizer 念，念到哪句高亮哪句，
// 念出当前页就翻页，念完一节接下一节。文字只在内存里过一遍，不联网、不留存。
//
// 为什么不用 foliate 的 tts.js：它把一段正文转成带 <mark> 的 SSML，给按 SSML 报标记的引擎用。
// 实测系统语音合成到缓冲区时会报这些标记，但有三处不合用：
// 1. SSML 的文字取自整段的克隆，<rt>、<rp> 也在里面，日文带 ruby 的词会念两遍（「吾輩わがはい」），
//    过滤只能改 tts.js 本身；2. 每句对应的 Range 是私有的，只能靠高亮回调绕出来；
// 3. 一句一个 utterance 靠 didStart / didFinish 推进，句子边界不依赖各家语音对 SSML 的解析。
// 分句方法照它的来：按块级元素分段，段内用 Intl.Segmenter 按句切，再映射回文本节点。
import { Overlayer } from './foliate/overlayer.js'

const BLOCK = ['address', 'article', 'aside', 'blockquote', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'li',
  'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']
const BLOCK_SELECTOR = BLOCK.join(', ')
// 注音和括号（ruby 的读法）、脚本样式不念
const SKIP = new Set(['rt', 'rp', 'script', 'style'])
const SPEAKABLE = /[\p{L}\p{N}]/u
const CJK_CHAR = '[\\u3040-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af，。、；：？！「」『』（）]'
const CJK_GAP = new RegExp(`(${CJK_CHAR})\\s+(?=${CJK_CHAR})`, 'g')
export const SPEAK_KEY = 'leaf-speak' // 正在念的那句在 foliate 画层里的键
const AHEAD = 2 // 交给 Swift 排队的句数：正在念的一句加下一句，句间不断气

const BREAK = new Set(BLOCK)
const SENTENCE_END = /[.!?。！？…:：;；」』”’"')）\]】》〉]\s*$/
// 一段 = 同一个块级元素里连着的文本节点。<br> 看情况：前面的话说完了（句末标点）或连着两个 <br> 就断开，
// 青空文庫式的正文整篇靠 <br> 分行；一句话中间的硬换行（Gutenberg 的版权页）不断，免得半句半句地念。
// 产出 { nodes, gaps }：gaps 里的节点前面有一个没断开的 <br>，念的时候补一个空格
function* blocksOf(doc) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.nodeType === 1 && SKIP.has(node.localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  let nodes = [], gaps = new Set(), owner = null, pendingBreak = false
  const flush = function* () {
    if (nodes.length) yield { nodes, gaps }
    nodes = []; gaps = new Set(); pendingBreak = false
  }
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 1) {
      if (BREAK.has(node.localName) || node.localName === 'hr') yield* flush()
      else if (node.localName === 'br' && nodes.length) {
        if (pendingBreak || SENTENCE_END.test(nodes.map(x => x.data).join('').slice(-8))) yield* flush()
        else pendingBreak = true
      }
      continue
    }
    if (!node.data) continue
    const block = node.parentElement?.closest(BLOCK_SELECTOR) ?? null
    if (block !== owner) yield* flush()
    owner = block
    if (pendingBreak && node.data.trim()) { gaps.add(node); pendingBreak = false }
    nodes.push(node)
  }
  yield* flush()
}

// 一段里的句子：{ range, text }。range 画高亮和判断在不在当前页，text 是去掉注音后要念的字
function* sentencesOf({ nodes, gaps }, segmenter) {
  const text = nodes.map(node => node.data).join('')
  if (!SPEAKABLE.test(text)) return
  const doc = nodes[0].ownerDocument
  const starts = [] // 每个节点在 text 里的起点
  let sum = 0
  for (const node of nodes) { starts.push(sum); sum += node.length }
  let n = 0
  const locate = (at, isEnd) => {
    // 句首取下一个节点的开头，句尾留在上一个节点的末尾
    while (n < nodes.length - 1 && (isEnd ? at > starts[n] + nodes[n].length : at >= starts[n] + nodes[n].length)) n++
    return n
  }
  // 源码里的换行在分句规则里是强制断句，硬换行的文本会被半句半句切开；换成等长的空格再分，位置不变
  for (const { index, segment } of segmenter.segment(text.replace(/[\r\n\u0085\u2028\u2029]/g, ' '))) {
    if (!SPEAKABLE.test(segment)) continue
    const start = index + segment.length - segment.trimStart().length
    const end = index + segment.trimEnd().length
    const first = locate(start, false)
    const last = locate(end, true)
    const range = doc.createRange()
    range.setStart(nodes[first], start - starts[first])
    range.setEnd(nodes[last], end - starts[last])
    // 要念的字：没断开的 <br> 处补空格（cost<br>whatsoever 不能念成一个词）
    let spoken = ''
    for (let i = first; i <= last; i++) {
      if (i > first && gaps.has(nodes[i])) spoken += ' '
      spoken += nodes[i].data.slice(Math.max(start - starts[i], 0), Math.max(end - starts[i], 0))
    }
    yield { range, text: spoken.trim().replace(/\s+/g, ' ').replace(CJK_GAP, '$1') }
  }
}

// 从 from（当前页的范围）起的句子；from 之前开头的句子跳过
function* sentencesFrom(doc, lang, from) {
  let segmenter
  try { segmenter = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' }) } catch { segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' }) }
  for (const block of blocksOf(doc)) {
    const last = block.nodes.at(-1)
    if (from && from.comparePoint(last, last.length) < 0) continue // 整段都在当前页之前
    for (const sentence of sentencesOf(block, segmenter)) {
      if (from && from.comparePoint(sentence.range.startContainer, sentence.range.startOffset) < 0) continue
      from = null
      yield sentence
    }
  }
}

// 语音跟书的语言走：先看元数据；元数据常常不可靠（转换工具留下的 en、TXT 没有语言），
// 所以再看这一节实际是什么文字。中日韩文字为主就一定给中日韩语音；
// 标的是中日韩、实际不是的，返回空串让 Swift 按文字识别
export const languageOf = (doc, metadata) => {
  const meta = String([metadata?.language].flat()[0] ?? '') || doc.documentElement.lang || doc.documentElement.getAttribute('xml:lang') || ''
  const primary = meta.toLowerCase().split(/[-_]/)[0]
  const metaScript = { zh: 'zh', chi: 'zh', zho: 'zh', ja: 'ja', jpn: 'ja', ko: 'ko', kor: 'ko' }[primary]
  const sample = (doc.body?.textContent ?? '').slice(0, 4000).replace(/[\s\p{P}\p{N}\p{S}]/gu, '')
  const count = re => sample.match(re)?.length ?? 0
  const kana = count(/[\u3040-\u30ff]/g), hangul = count(/[\uac00-\ud7af]/g), han = count(/[\u3400-\u9fff\uf900-\ufaff]/g)
  const cjk = kana + hangul + han
  if (sample.length && cjk > sample.length / 3) {
    const script = hangul > cjk / 3 ? 'ko' : kana > cjk / 20 ? 'ja' : 'zh'
    return metaScript === script ? meta : script
  }
  return metaScript && sample.length > 40 ? '' : meta
}

export const makeReadAloud = ({ view, post, color, perf = () => {} }) => {
  let state = 'stopped' // playing / paused
  let run = 0 // 每次从头排句子加一，旧一轮的回调作废
  let seq = 0
  let doc = null, lang = '', iter = null
  const queued = new Map() // id → 句子，已交给 Swift 还没念完的
  let spoken = null // 正在念的那句的 Range
  let stale = false // 暂停时翻了页：继续时从新的一页重排
  let userMoved = false, resyncTimer = null
  let emptySections = 0

  const setState = next => {
    if (state === next) return
    state = next
    post({ type: 'speech', action: 'state', state })
  }
  // 高亮画在 foliate 的画层上（和标注同一层，重排时它自己重画）。
  // 试过 CSS 自定义高亮（::highlight）：WebKit 只给 ruby 里的字上了色，普通文本节点不画
  const overlayerOf = d => view.renderer?.getContents?.().find(c => c.doc === d)?.overlayer
  const clearHighlight = () => {
    if (spoken) overlayerOf(spoken.startContainer.ownerDocument)?.remove(SPEAK_KEY)
    spoken = null
  }
  const highlight = range => {
    clearHighlight()
    const overlayer = overlayerOf(range.startContainer.ownerDocument)
    if (!overlayer) return
    spoken = range
    overlayer.add(SPEAK_KEY, range, Overlayer.highlight, { color: color() })
  }
  // 这句的开头在不在当前页（页首 ≤ 句首 < 页尾）；不在就翻到它所在的那页
  const reveal = range => {
    const page = view.lastLocation?.range
    const d = range.startContainer.ownerDocument
    if (page && page.startContainer.ownerDocument === d) {
      const point = d.createRange()
      point.setStart(range.startContainer, range.startOffset)
      if (page.compareBoundaryPoints(Range.START_TO_START, point) <= 0 && page.compareBoundaryPoints(Range.END_TO_END, point) > 0) return
    }
    view.renderer.scrollToAnchor(range)?.catch?.(() => {})
  }
  // 藏起来的内容不念：书里折叠的脚注（display: none）没有矩形
  const visible = range => range.getClientRects().length > 0

  const flush = () => {
    queued.clear()
    post({ type: 'speech', action: 'flush' })
  }
  const pump = () => {
    while (iter && queued.size < AHEAD) {
      const { done, value } = iter.next()
      if (done) { iter = null; break }
      if (!visible(value.range)) continue
      emptySections = 0
      const id = `${run}.${++seq}`
      queued.set(id, value)
      post({ type: 'speech', action: 'speak', id, text: value.text, lang })
    }
    if (!iter && !queued.size) nextSection()
  }
  // 从当前页（atPage）或这一节的开头排句子
  const begin = atPage => {
    run++
    flush()
    clearHighlight()
    stale = false
    const content = view.renderer?.getContents?.()[0]
    if (!content?.doc?.body) return stop()
    doc = content.doc
    lang = languageOf(doc, view.book?.metadata)
    const page = atPage ? view.lastLocation?.range : null
    perf('readAloud', performance.now(), { section: content.index, lang, atPage }) // Debug 构建记一笔：念到第几节、认成什么语言
    iter = sentencesFrom(doc, lang, page?.startContainer.ownerDocument === doc ? page : null)
    pump()
  }
  const nextSection = async () => {
    const mine = run
    // 连着好几节都没有可念的字（插图、空白页）就停，别一路翻下去
    if (++emptySections > 8) return stop()
    await view.renderer.nextSection()
    if (mine !== run || state === 'stopped') return
    const now = view.renderer.getContents()[0]?.doc
    if (!now || now === doc) return stop() // 没有下一节了：全书念完
    if (state === 'paused') { stale = true; return } // 等下一节的时候按了暂停：继续时从这一节排
    begin(false)
  }
  const stop = () => {
    run++
    clearTimeout(resyncTimer)
    userMoved = false
    iter = null
    flush()
    clearHighlight()
    setState('stopped')
  }

  return {
    get active() { return state !== 'stopped' },
    // 工具栏按钮和菜单：没在念就从当前页开始，在念就暂停，暂停着就继续
    toggle() {
      // 漫画和固定版式的书整页是图，没有可念的正文
      if (!view.book || view.book.rendition?.layout === 'pre-paginated') return
      if (state === 'stopped') { setState('playing'); emptySections = 0; begin(true) }
      else if (state === 'playing') { setState('paused'); post({ type: 'speech', action: 'pause' }) }
      else {
        setState('playing')
        if (stale) begin(true)
        else post({ type: 'speech', action: 'resume' })
      }
    },
    stop() { if (state !== 'stopped') stop() },
    // Swift 回报：这一句开始念了 / 念完了
    didStart(id) {
      const sentence = queued.get(id)
      if (!sentence || state === 'stopped') return
      highlight(sentence.range)
      reveal(sentence.range)
    },
    didFinish(id) {
      if (!queued.delete(id) || state === 'stopped') return
      if (!queued.size) clearHighlight()
      pump()
    },
    // 读者自己翻页、跳转：朗读跟到新的那页。跳转会连着触发几次 relocate，等它停下再重排
    userMoved() { if (state !== 'stopped') userMoved = true },
    relocated() {
      if (!userMoved) return
      clearTimeout(resyncTimer)
      resyncTimer = setTimeout(() => {
        userMoved = false
        if (state === 'playing') begin(true)
        else if (state === 'paused') { run++; iter = null; flush(); clearHighlight(); stale = true }
      }, 250)
    },
  }
}
