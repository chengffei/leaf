// TXT 的标注按原文重新定位。TXT 是当场分章的，CFI 里带章节序号：分章规则一改（如 0.5.4 加「第X則」），
// 旧标注就指到别处去了。标注里存着原文，开书时对一遍，对不上就全书找这段字，取离原位置最近的一处。
// 找不到的原样留着，不删。比较时去掉所有空白：选区文字和 Range 文字的换行不一样
const BYTES_PER_LOC = 1500 // 与 app.js 的 SIZE_PER_LOC 一致
const squash = s => (s ?? '').replace(/\s+/g, '')

const stillThere = async (view, a, docOf) => {
  try {
    const { index, anchor } = await view.resolveNavigation(a.cfi)
    const doc = docOf(index)
    const range = anchor(doc)
    if (a.kind === 'highlight') return squash(range.toString()) === squash(a.text)
    // 书签的 CFI 是当页，存的是当页开头几十个字
    const rest = doc.createRange()
    rest.setStart(range.startContainer, range.startOffset)
    rest.setEnd(doc.body, doc.body.childNodes.length)
    return squash(rest.toString()).startsWith(squash(a.text))
  } catch { return false }
}

// 一节的无空白全文，和每个文本节点在里面的起点
const indexText = doc => {
  const nodes = []
  let text = ''
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  for (let node; (node = walker.nextNode());) {
    const part = squash(node.data)
    if (part) nodes.push({ node, start: text.length })
    text += part
  }
  return { text, nodes }
}
// 无空白全文里的第 i 个字 → 文本节点和偏移
const pointAt = (nodes, i) => {
  const { node, start } = nodes.findLast(x => x.start <= i)
  let left = i - start
  for (let k = 0; k < node.data.length; k++) {
    if (/\s/.test(node.data[k])) continue
    if (left-- === 0) return { node, offset: k }
  }
}

/// 返回挪了位置的那几条（已改好 cfi 和 chapter）；a.location 用来在重复的句子里挑最近的
export const relocateAnnotations = async (view, list) => {
  const { sections, toc } = view.book
  let last = null
  const docOf = index => (last?.index === index ? last : last = { index, doc: sections[index].createDocument() }).doc
  const lost = []
  for (const a of list) if (squash(a.text) && !await stillThere(view, a, docOf)) lost.push(a)
  if (!lost.length) return []

  const best = new Map() // 标注 → { distance, index, range }
  let before = 0
  for (const [index, section] of sections.entries()) {
    const doc = section.createDocument()
    const { text, nodes } = indexText(doc)
    for (const a of lost) {
      const needle = squash(a.text)
      for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) {
        const distance = Math.abs((before + i / text.length * section.size) / BYTES_PER_LOC - a.location)
        if (distance >= (best.get(a)?.distance ?? Infinity)) continue
        const from = pointAt(nodes, i), to = pointAt(nodes, i + needle.length - 1)
        const range = doc.createRange()
        range.setStart(from.node, from.offset)
        range.setEnd(to.node, to.offset + 1)
        best.set(a, { distance, index, range })
      }
    }
    before += section.size
    if (index % 20 === 19) await new Promise(r => setTimeout(r)) // 大书别卡住翻页
  }
  for (const [a, { index, range }] of best) {
    a.cfi = view.getCFI(index, range)
    a.chapter = (toc?.findLast(item => Number(item.href) <= index)?.label ?? '').trim()
  }
  return [...best.keys()]
}
