// 大章节分块：EPUB 里超过 CHUNK_MIN 的章节切成几个虚拟章节，开书只排第一块。
// 只动书对象（sections、resolveHref、resolveCFI），foliate 不打补丁。
// 块外的节点不删：元素换成页面外的空 span、文本置空，DOM 路径与原章节一致，
// 所以 CFI 照旧按原章节生成和解析，存下的进度不受影响。
const CHUNK_MIN = 128 * 1024 // 章节超过这么多字节才切
const CHUNK_SIZE = 64 * 1024 // 每块目标字节数

const fragmentOf = (doc, id) => doc.getElementById(id)
  ?? doc.querySelector(`[name="${CSS.escape(id)}"]`)

// 从 body 往下穿过只有一个元素子节点的包装层，到能切的那一层
const containerOf = doc => {
  let el = doc.body
  while (el?.children.length === 1
    && ![...el.childNodes].some(n => n.nodeType === 3 && n.data.trim())) el = el.firstElementChild
  return el
}

// 正文全包在一个大节点里的章节（青空文庫转出的 EPUB 常见：标题之外只有一个 div，段落靠 <br> 分）
// 只按容器的直接子节点切就切不开。一个节点比一整块还大、又是这几种包装元素时，往里展开，
// 拿它的子节点当切分单位；表格、列表项编号、ruby 这些拆开会坏的不展开
const SPLITTABLE = new Set(['div', 'section', 'article', 'main', 'aside', 'blockquote', 'p', 'span', 'font', 'center', 'ul'])
// 块边界会强制换页，尽量落在换行或块级元素处，别把一句话拦腰切到两页
const BLOCK = new Set(['br', 'hr', 'p', 'div', 'section', 'article', 'main', 'aside', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'dl', 'li', 'table', 'pre', 'figure', 'header', 'footer', 'nav', 'center'])
const isBlock = node => node?.nodeType === 1 && BLOCK.has(node.localName)
const weightOf = node => (node.textContent?.length ?? 0) + 1

// 每个切分单位分到哪一块：按文字量累计均分；单位够多时保证每块至少一个
const plans = new WeakMap()
const planOf = (doc, n) => {
  if (plans.has(doc)) return plans.get(doc)
  const container = containerOf(doc)
  let plan = null
  if (container) {
    const top = [...container.childNodes]
    const limit = top.reduce((a, x) => a + weightOf(x), 0) / n // 一块大约这么多字
    const nodes = []
    const wrappers = [] // 被展开的包装元素
    const flatten = list => {
      for (const node of list) {
        if (node.nodeType === 1 && SPLITTABLE.has(node.localName) && node.childNodes.length && weightOf(node) > limit) {
          wrappers.push(node)
          flatten([...node.childNodes])
        } else nodes.push(node)
      }
    }
    flatten(top)
    const weights = nodes.map(weightOf)
    const total = weights.reduce((a, b) => a + b, 0)
    const chunkOf = []
    // 位置按「已定的块 + 剩下的文字均分给剩下的块」算；从没推迟过时就是全章均分
    let sum = 0, prev = 0, base = 0, baseChunk = 0, late = false
    for (const [i, w] of weights.entries()) {
      const pos = baseChunk + (sum - base) / (total - base) * (n - baseChunk)
      const mustReach = n - (nodes.length - i) // 剩下的单位得够填满后面的块
      const next = i === 0 ? 0 : Math.min(prev + 1, Math.max(prev, Math.floor(pos), mustReach))
      if (next > prev) {
        // 该换块了：等到换行、块级元素或走出一个包装元素处再换；一直等不到（整段没有换行）就在超出半块时硬切
        const boundary = isBlock(nodes[i]) || isBlock(nodes[i - 1]) || nodes[i].parentNode !== nodes[i - 1].parentNode
        if (mustReach > prev || boundary || pos - next > 0.5) {
          prev = next
          // 推迟过的：后面的块按剩下的文字重新均分，不然紧跟着又会切出一个几个字的小块
          if (late) { base = sum; baseChunk = next; late = false }
        } else late = true
      }
      chunkOf.push(prev)
      sum += w
    }
    const chunk = new Map(nodes.map((node, i) => [node, chunkOf[i]]))
    // 包装元素横跨哪几块：[第一块, 最后一块]
    const spans = new Map()
    for (const [i, node] of nodes.entries()) {
      for (let x = node.parentNode; x && x !== container; x = x.parentNode) {
        const span = spans.get(x)
        if (span) span[1] = chunkOf[i]
        else spans.set(x, [chunkOf[i], chunkOf[i]])
      }
    }
    plan = { container, chunk, spans, count: (chunkOf.at(-1) ?? 0) + 1 }
  }
  plans.set(doc, plan)
  return plan
}

// 节点落在哪一块：往上找到所在的切分单位；节点本身是展开了的包装元素时取它的第一块
const chunkOfNode = (plan, node) => {
  if (!plan) return 0
  for (let x = node; x && x !== plan.container; x = x.parentNode) {
    if (plan.chunk.has(x)) return plan.chunk.get(x)
    if (plan.spans.has(x)) return plan.spans.get(x)[0]
  }
  return 0
}

// 只留第 k 块；目录片段落在块外时，在占位元素里放同 id 的空标记，
// 好让 foliate 的目录进度照原顺序比较位置
const cut = (doc, plan, k, fragments) => {
  // 片段登记在它的每一层祖先上：哪一层被整个换成占位，标记就放进那个占位。
  // 片段就是被换掉的元素本身时不用标记：占位保留 id
  const inside = new Map()
  for (const id of fragments) {
    for (let x = fragmentOf(doc, id)?.parentNode; x && x !== plan.container; x = x.parentNode)
      inside.set(x, [...inside.get(x) ?? [], id])
  }
  const drop = node => {
    if (node.nodeType === 1) {
      // 整个换成空 span：元素个数和顺序不变，CFI 照旧。只留 id、name 供链接和目录定位。
      // 占位挪到页面外：foliate 按矩形判断可见范围，display: none 或 <br> 这类不吃定位的元素
      // 矩形在原点，会被算进第一页；留在原位的零高块会被算进最后一页
      // 用 fixed 不用 absolute：absolute 的占位留在多栏排版里，一块里有上万个时（正文是一串文本、ruby、<br>）
      // 光排它们就要两秒多；fixed 脱离多栏，同样的一块 0.15 秒
      const span = doc.createElementNS(node.namespaceURI, 'span')
      for (const name of ['id', 'name']) if (node.hasAttribute(name)) span.setAttribute(name, node.getAttribute(name))
      span.setAttribute('style', PLACEHOLDER)
      span.append(...(inside.get(node) ?? []).map(id => {
        const marker = doc.createElementNS(node.namespaceURI, 'span')
        marker.id = id
        return marker
      }))
      node.replaceWith(span)
    } else if (node.nodeType === 3) node.data = ''
  }
  // 展开了的包装元素：这一块里有它的内容就留下外壳往里走，没有就整个换掉
  const visit = parent => {
    for (const node of [...parent.childNodes]) {
      const span = plan.spans.get(node)
      if (span && k >= span[0] && k <= span[1]) visit(node)
      else if (span || plan.chunk.get(node) !== k) drop(node)
    }
  }
  visit(plan.container)
  return doc
}

const PLACEHOLDER = ['display: block', 'position: fixed', 'left: -99999px', 'top: -99999px',
  'width: 0', 'height: 0', 'margin: 0', 'padding: 0', 'border: 0', 'overflow: hidden']
  .map(x => `${x} !important`).join('; ')

const serialize = (doc, type) => type.includes('xml')
  ? new XMLSerializer().serializeToString(doc)
  : '<!DOCTYPE html>\n' + doc.documentElement.outerHTML

// 原章节文档只缓存最近一章：查找会逐章扫，全缓存会把合集撑爆内存
let rawCache = null
let renderedCache = null

export const chunkSections = book => {
  if (!book.resources?.manifest || book.rendition?.layout === 'pre-paginated') return
  const isHTML = s => /html/.test(book.resources.getItemByHref(s.id)?.mediaType ?? '')
  if (!book.sections.some(s => s.size > CHUNK_MIN && isHTML(s))) return

  // 目录和页码表里落在大章节的片段
  const tocFragments = new Map()
  const walk = list => list?.forEach(item => {
    const [path, frag] = item.href?.split('#') ?? []
    if (frag) tocFragments.set(path, [...tocFragments.get(path) ?? [], frag])
    walk(item.subitems)
  })
  walk(book.toc)
  walk(book.pageList)

  const splits = new Map() // 原章节序号 → { first, n, raw() }
  const newIndex = []
  const sections = []
  for (const [i, section] of book.sections.entries()) {
    newIndex[i] = sections.length
    if (!(section.size > CHUNK_MIN && isHTML(section))) {
      sections.push(section)
      continue
    }
    const n = Math.ceil(section.size / CHUNK_SIZE)
    const fragments = tocFragments.get(section.id) ?? []
    const split = {
      first: sections.length,
      n,
      raw: () => {
        if (rawCache?.split !== split)
          rawCache = { split, doc: Promise.resolve(section.createDocument()) }
        return rawCache.doc
      },
      // 已经按渲染版排过版的文档（资源链接换成了 blob），按 URL 缓存
      rendered: async url => {
        if (renderedCache?.url !== url) renderedCache = {
          url, doc: fetch(url).then(r => r.blob()).then(async blob => {
            const type = blob.type || 'application/xhtml+xml'
            return { type, doc: new DOMParser().parseFromString(await blob.text(), type) }
          }),
        }
        return renderedCache.doc
      },
      // 块数不够时（单个节点特别大，或文档没有 body），多出来的空块标成非线性，翻页跳过
      markEmpty: plan => {
        for (let k = plan?.count ?? 1; k < n; k++) sections[split.first + k].linear = 'no'
      },
    }
    splits.set(i, split)
    for (let k = 0; k < n; k++) {
      let url = null
      sections.push({
        ...section,
        size: section.size / n,
        load: async () => {
          const src = await section.load()
          const { type, doc } = await split.rendered(src)
          const copy = doc.cloneNode(true)
          const plan = planOf(copy, n)
          split.markEmpty(plan)
          if (!plan && k === 0) return src // 切不了就由第一块整章渲染
          if (plan) cut(copy, plan, k, fragments)
          else copy.documentElement.replaceChildren()
          url = URL.createObjectURL(new Blob([serialize(copy, type)], { type }))
          return url
        },
        unload: () => {
          if (url) URL.revokeObjectURL(url)
          url = null
          section.unload()
        },
        createDocument: async () => {
          const doc = await split.raw()
          const plan = planOf(doc, n)
          if (!plan) return k === 0 ? doc : document.implementation.createHTMLDocument()
          const copy = doc.cloneNode(true)
          return cut(copy, planOf(copy, n), k, fragments)
        },
      })
    }
  }
  book.sections = sections

  // 链接和 CFI 先按原章节解析，落到大章节时再看具体在哪一块
  const resolveHref = book.resolveHref.bind(book)
  book.resolveHref = href => {
    const r = resolveHref(href)
    if (!r || r.index < 0) return r
    const split = splits.get(r.index)
    if (!split) return { ...r, index: newIndex[r.index] }
    const hash = href.split('#')[1]
    if (!hash) return { ...r, index: split.first }
    return split.raw().then(doc => {
      const plan = planOf(doc, split.n)
      const el = fragmentOf(doc, hash)
      return { ...r, index: split.first + chunkOfNode(plan, el) }
    })
  }
  const resolveCFI = book.resolveCFI.bind(book)
  book.resolveCFI = cfi => {
    const r = resolveCFI(cfi)
    if (!r || r.index < 0) return r
    const split = splits.get(r.index)
    if (!split) return { ...r, index: newIndex[r.index] }
    return split.raw().then(doc => {
      let node = null
      try {
        // 指向元素的 CFI 解析成「父节点 + 第几个子节点」，取那个子节点
        const { startContainer, startOffset } = r.anchor(doc) ?? {}
        node = startContainer?.nodeType === 1 ? startContainer.childNodes[startOffset] ?? startContainer : startContainer
      } catch { /* 解析不了就去第一块 */ }
      return { ...r, index: split.first + chunkOfNode(planOf(doc, split.n), node) }
    })
  }
}
