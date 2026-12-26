#!/usr/bin/env python3
"""从 index.template.html 生成介绍页，八种语言，与 app 一致。

模板里只写英文和简体中文（<span lang="en"> / <span lang="zh">）；其余六种语言在
scripts/site/i18n/<lang>.json 里按英文原文查译文，缺一条就报错，不会悄悄退回英文。
头部（标题、描述、OG、hreflang、JSON-LD）按语言生成；FAQ 结构化数据直接解析页面里的 FAQ；
sitemap 一并生成。改页面请改模板和译文表，然后运行：python3 scripts/site/build.py
"""
import datetime
import html
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
TEMPLATE = HERE / "index.template.html"
SITE = "https://chengffei.github.io/leaf/"
DOWNLOAD = "https://github.com/chengffei/leaf/releases/latest/download/Leaf.dmg"
DOWNLOAD_AS = "https://github.com/chengffei/leaf/releases/latest/download/Leaf-AppleSilicon.dmg"
# 结构化数据里的功能列表，各语言共用英文
FEATURES = [
    "Opens EPUB, MOBI, AZW3, PDF, FB2, FBZ, CBZ and TXT without conversion",
    "TXT with automatic encoding detection (UTF-8, GBK, Big5) and chapter detection",
    "Highlights, notes and bookmarks, exported as Markdown or Kindle My Clippings",
    "One-step dictionary lookup",
    "Read aloud with the macOS system voice, highlighting each sentence",
    "Vertical text for Japanese books",
    "Any installed font, Literata built in, adjustable size, weight, spacing and margins",
    "Paper, sepia, e-ink and dark themes",
    "Time left estimated from your own reading speed",
    "No library, no account, no sync",
]

VERSION = re.search(r'MARKETING_VERSION: "([^"]+)"', (ROOT / "project.yml").read_text()).group(1)
TODAY = datetime.date.today()

MONTHS = {
    "fr": ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
    "de": ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
    "es": ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
}
DATES = {
    "en": f"{TODAY:%-d %B %Y}",
    "zh": f"{TODAY.year} 年 {TODAY.month} 月 {TODAY.day} 日",
    "zh-Hant": f"{TODAY.year} 年 {TODAY.month} 月 {TODAY.day} 日",
    "ja": f"{TODAY.year}年{TODAY.month}月{TODAY.day}日",
    "ko": f"{TODAY.year}년 {TODAY.month}월 {TODAY.day}일",
    "fr": f"{TODAY.day} {MONTHS['fr'][TODAY.month - 1]} {TODAY.year}",
    "de": f"{TODAY.day}. {MONTHS['de'][TODAY.month - 1]} {TODAY.year}",
    "es": f"{TODAY.day} de {MONTHS['es'][TODAY.month - 1]} de {TODAY.year}",
}

# 顺序 = 语言菜单的顺序。dir 是 docs 下的目录（英文在根）
PAGES = {
    "en": dict(dir="", html_lang="en", og_locale="en_US", name="English",
        title="Leaf — Free EPUB, MOBI & TXT Reader for Mac, Open Source",
        description="A fast, native ebook reader for Mac. Opens EPUB, MOBI, AZW3, PDF, FB2, CBZ and TXT in about a second; close the window and it quits, no ⌘Q. No library, no account. Free and open source.",
        og_description="A small, native ebook reader for Mac: EPUB, MOBI, AZW3, PDF, FB2, CBZ and TXT. Highlights, notes, Kindle-style export. No library, no account. Free and open source.",
        app_description="A fast, native Mac ebook reader that quits when you close it. Opens EPUB, MOBI, AZW3, PDF, FB2, CBZ and TXT. No library, no account."),
    "zh": dict(dir="zh/", html_lang="zh-Hans", og_locale="zh_CN", name="简体中文",
        title="Leaf — 免费开源的 Mac 电子书阅读器，支持 EPUB、MOBI、TXT",
        description="又快又轻的原生 Mac 电子书阅读器。EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT 约一秒打开，关窗就退出，不用 ⌘Q。没有书库，不要账号，免费开源。",
        og_description="小巧的原生 Mac 电子书阅读器：EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT 双击就读，TXT 自动分章。高亮笔记可导出，不建书库，不要账号，免费开源。",
        app_description="又快又轻的原生 Mac 电子书阅读器，关窗即退出。打开 EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT，没有书库，不用账号。"),
    "zh-Hant": dict(dir="zh-hant/", html_lang="zh-Hant", og_locale="zh_TW", name="繁體中文",
        title="Leaf — 免費開源的 Mac 電子書閱讀器，支援 EPUB、TXT 與直排",
        description="又快又輕的原生 Mac 電子書閱讀器。EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT 約一秒打開，關窗就結束，不必 ⌘Q。支援直排。沒有書庫，不用帳號，免費開源。",
        og_description="小巧的原生 Mac 電子書閱讀器：EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT 按兩下就讀，支援直排，TXT 自動分章。免費開源，不建書庫。",
        app_description="又快又輕的原生 Mac 電子書閱讀器，關窗即結束。打開 EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT，沒有書庫，不用帳號。"),
    "ja": dict(dir="ja/", html_lang="ja", og_locale="ja_JP", name="日本語",
        title="Leaf — 無料の Mac 用 EPUB・TXT リーダー、縦書き対応",
        description="速くて軽いネイティブの Mac 用電子書籍リーダー。EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT を約 1 秒で開き、ウインドウを閉じれば終了、⌘Q は不要。縦書き対応。ライブラリもアカウントも不要、無料・オープンソース。",
        og_description="EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT をダブルクリックで読める、縦書き対応の小さな Mac 用電子書籍リーダー。ハイライトとメモを書き出せます。無料・オープンソース。",
        app_description="ウインドウを閉じれば終了する、速くて軽いネイティブの Mac 用電子書籍リーダー。EPUB、MOBI、AZW3、PDF、FB2、CBZ、TXT を開けます。ライブラリもアカウントも不要。"),
    "ko": dict(dir="ko/", html_lang="ko", og_locale="ko_KR", name="한국어",
        title="Leaf — 무료 Mac EPUB·MOBI·TXT 전자책 리더",
        description="빠르고 가벼운 네이티브 Mac 전자책 리더. EPUB, MOBI, AZW3, PDF, FB2, CBZ, TXT를 약 1초 만에 열고, 창을 닫으면 바로 종료되어 ⌘Q가 필요 없습니다. 라이브러리도 계정도 없음. 무료 오픈 소스.",
        og_description="EPUB, MOBI, AZW3, PDF, FB2, CBZ, TXT를 두 번 클릭해 읽는 작고 네이티브한 Mac 전자책 리더. 하이라이트와 메모 내보내기. 무료 오픈 소스.",
        app_description="창을 닫으면 바로 종료되는 빠르고 가벼운 네이티브 Mac 전자책 리더. EPUB, MOBI, AZW3, PDF, FB2, CBZ, TXT를 엽니다. 라이브러리도 계정도 없습니다."),
    "fr": dict(dir="fr/", html_lang="fr", og_locale="fr_FR", name="Français",
        title="Leaf — Lecteur EPUB, MOBI et TXT gratuit pour Mac, open source",
        description="Un lecteur d’ebooks natif et rapide pour Mac. Ouvre EPUB, MOBI, AZW3, PDF, FB2, CBZ et TXT en une seconde environ ; fermez la fenêtre et il quitte, sans ⌘Q. Sans bibliothèque ni compte. Gratuit et open source.",
        og_description="Un petit lecteur d’ebooks natif pour Mac : EPUB, MOBI, AZW3, PDF, FB2, CBZ et TXT. Surlignages et notes exportables. Sans bibliothèque ni compte. Gratuit et open source.",
        app_description="Un lecteur d’ebooks natif et rapide pour Mac, qui quitte dès que vous fermez la fenêtre : EPUB, MOBI, AZW3, PDF, FB2, CBZ et TXT. Sans bibliothèque ni compte."),
    "de": dict(dir="de/", html_lang="de", og_locale="de_DE", name="Deutsch",
        title="Leaf — Kostenloser EPUB-, MOBI- und TXT-Reader für den Mac",
        description="Ein schneller, nativer E-Book-Reader für den Mac. Öffnet EPUB, MOBI, AZW3, PDF, FB2, CBZ und TXT in etwa einer Sekunde; Fenster schließen, und er ist beendet – kein ⌘Q. Keine Bibliothek, kein Konto. Kostenlos und Open Source.",
        og_description="Ein kleiner nativer E-Book-Reader für den Mac: EPUB, MOBI, AZW3, PDF, FB2, CBZ und TXT. Markierungen und Notizen exportierbar. Keine Bibliothek, kein Konto. Kostenlos und Open Source.",
        app_description="Ein schneller, nativer E-Book-Reader für den Mac, der beim Schließen des Fensters endet: EPUB, MOBI, AZW3, PDF, FB2, CBZ und TXT. Keine Bibliothek, kein Konto."),
    "es": dict(dir="es/", html_lang="es", og_locale="es_ES", name="Español",
        title="Leaf — Lector de EPUB, MOBI y TXT gratis para Mac",
        description="Un lector de ebooks nativo y rápido para Mac. Abre EPUB, MOBI, AZW3, PDF, FB2, CBZ y TXT en un segundo aproximadamente; cierra la ventana y se cierra la app, sin ⌘Q. Sin biblioteca ni cuenta. Gratis y de código abierto.",
        og_description="Un pequeño lector de ebooks nativo para Mac: EPUB, MOBI, AZW3, PDF, FB2, CBZ y TXT. Subrayados y notas exportables. Sin biblioteca ni cuenta. Gratis y de código abierto.",
        app_description="Un lector de ebooks nativo y rápido para Mac que se cierra al cerrar la ventana: EPUB, MOBI, AZW3, PDF, FB2, CBZ y TXT. Sin biblioteca ni cuenta."),
}
# 首屏截图：每种语言用本语言的公版经典，日文竖排。英文是爱丽丝（reading.png）
SHOTS = {
    "en": ("reading.png", "Leaf reading Alice’s Adventures in Wonderland on Mac in two-column layout"),
    "zh": ("reading-zh-hans.png", "Leaf 在 Mac 上双栏阅读鲁迅《狂人日记》"),
    "zh-Hant": ("reading-zh-hant.png", "Leaf 在 Mac 上雙欄閱讀《紅樓夢》"),
    "ja": ("reading-ja.png", "Leaf で夏目漱石『吾輩は猫である』を縦書きで読む"),
    "ko": ("reading-ko.png", "Leaf에서 이상의 『날개』를 두 단으로 읽는 모습"),
    "fr": ("reading-fr.png", "Leaf lisant Du côté de chez Swann de Proust sur Mac, en deux colonnes"),
    "de": ("reading-de.png", "Leaf liest Kafkas Die Verwandlung auf dem Mac, zweispaltig"),
    "es": ("reading-es.png", "Leaf leyendo Don Quijote de Cervantes en Mac, a dos columnas"),
}
# 目录面板截图：界面语言也切到本语言（启动参数 -AppleLanguages）
TOC_SHOTS = {
    "en": ("toc.png", "Leaf floating table of contents panel on macOS"),
    "zh": ("toc-zh-hans.png", "Leaf 的浮动目录面板，鲁迅《呐喊》"),
    "zh-Hant": ("toc-zh-hant.png", "Leaf 的浮動目錄面板，《紅樓夢》回目"),
    "ja": ("toc-ja.png", "Leaf の目次パネル、縦書きの『吾輩は猫である』"),
    "ko": ("toc-ko.png", "Leaf의 목차 패널, 이상 단편선"),
    "fr": ("toc-fr.png", "Le panneau Table des matières de Leaf, Du côté de chez Swann"),
    "de": ("toc-de.png", "Das Inhaltsverzeichnis-Panel von Leaf, Die Verwandlung"),
    "es": ("toc-es.png", "El panel de índice de Leaf, Don Quijote"),
}
for lang, page in PAGES.items():
    page["shot"], page["shot_alt"] = SHOTS[lang]
    page["toc_shot"], page["toc_shot_alt"] = TOC_SHOTS[lang]
    page["url"] = SITE + page["dir"]
    page["out"] = ROOT / "docs" / page["dir"] / "index.html"
    page["base"] = "../" if page["dir"] else ""
    page["updated"] = DATES[lang]

LANG_SPAN = r'<span lang="{}">(.*?)</span>'


def localize(text, lang):
    """只留本语言的文案。英文、简中直接取模板；其他语言按英文原文查译文表。"""
    if lang == "en":
        text = re.sub(LANG_SPAN.format("zh"), "", text, flags=re.S)
        return re.sub(LANG_SPAN.format("en"), r"\1", text, flags=re.S)
    if lang == "zh":
        text = re.sub(LANG_SPAN.format("en"), "", text, flags=re.S)
        return re.sub(LANG_SPAN.format("zh"), r"\1", text, flags=re.S)
    table = json.loads((HERE / "i18n" / f"{lang}.json").read_text())
    missing = sorted({s for s in re.findall(LANG_SPAN.format("en"), text, re.S) if s not in table})
    assert not missing, f"{lang}: {len(missing)} untranslated, first: {missing[0][:60]!r}"
    text = re.sub(LANG_SPAN.format("zh"), "", text, flags=re.S)
    return re.sub(LANG_SPAN.format("en"), lambda m: table[m.group(1)], text, flags=re.S)


GLOBE = ('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">'
         '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 2.6 15.4 0 18M12 3c-2.6 2.6-2.6 15.4 0 18"/></svg>')
CHEVRON = ('<svg class="chevron" width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" '
           'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5"/></svg>')


def language_menu(current):
    """导航里的语言菜单：按钮写当前语言，展开列出全部八种，当前那项打勾；不依赖 JS"""
    links = []
    for lang, page in PAGES.items():
        # 从当前页到目标页的相对路径：根页直接写目录名，子目录页先回上一级
        href = ("../" if PAGES[current]["dir"] else "") + page["dir"]
        if not href:
            href = "./" if not PAGES[current]["dir"] else "../"
        mark = ' aria-current="page"' if lang == current else ""
        links.append(f'<a href="{href}" hreflang="{page["html_lang"]}" lang="{page["html_lang"]}"{mark}>{page["name"]}</a>')
    return ('<details class="langs"><summary class="lang-toggle" aria-label="Language">'
            f'{GLOBE}<span>{PAGES[current]["name"]}</span>{CHEVRON}</summary><div class="langs-menu">' + "".join(links) + "</div></details>")


def plain(fragment):
    return html.unescape(re.sub(r"<[^>]+>", "", fragment)).strip()


def faq_items(page_html):
    pattern = r"<details><summary>(.*?)</summary><p>(.*?)</p></details>"
    return [(plain(q), plain(a)) for q, a in re.findall(pattern, page_html, re.S)]


def head(lang, page, faq):
    esc = lambda s: html.escape(s, quote=True)
    app = {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        "name": "Leaf",
        "description": page["app_description"],
        "applicationCategory": "ProductivityApplication",
        "applicationSubCategory": "Ebook reader",
        "operatingSystem": "macOS 15 or later",
        "softwareVersion": VERSION,
        "dateModified": TODAY.isoformat(),
        "inLanguage": page["html_lang"],
        "url": page["url"],
        "downloadUrl": [DOWNLOAD, DOWNLOAD_AS],
        "fileSize": "6 MB",
        "processorRequirements": "Apple silicon or Intel",
        "softwareRequirements": "macOS 15 or later",
        "featureList": FEATURES,
        "releaseNotes": "https://github.com/chengffei/leaf/releases",
        "fileFormat": ["application/epub+zip", "application/x-mobipocket-ebook", "application/vnd.amazon.mobi8-ebook", "application/pdf", "application/x-fictionbook+xml", "application/vnd.comicbook+zip", "text/plain"],
        "screenshot": SITE + "images/" + page["shot"],
        "image": SITE + "images/icon.png",
        "license": "https://www.gnu.org/licenses/gpl-3.0.html",
        "isAccessibleForFree": True,
        "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
        "author": {"@type": "Person", "name": "Felix", "url": "https://github.com/chengffei"},
        "codeRepository": "https://github.com/chengffei/leaf",
        "sameAs": ["https://github.com/chengffei/leaf"],
    }
    faq_ld = {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "inLanguage": page["html_lang"],
        "mainEntity": [
            {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}}
            for q, a in faq
        ],
    }
    ld = lambda d: '<script type="application/ld+json">\n' + json.dumps(d, ensure_ascii=False, indent=2) + "\n</script>"
    alternates = [f'<link rel="alternate" hreflang="{p["html_lang"]}" href="{p["url"]}">' for p in PAGES.values()]
    alternates.append(f'<link rel="alternate" hreflang="x-default" href="{SITE}">')
    locales = [f'<meta property="og:locale:alternate" content="{p["og_locale"]}">' for l, p in PAGES.items() if l != lang]
    return "\n".join([
        f"<title>{esc(page['title'])}</title>",
        f'<meta name="description" content="{esc(page["description"])}">',
        f'<link rel="canonical" href="{page["url"]}">',
        *alternates,
        f'<link rel="alternate" type="text/plain" title="llms.txt" href="{SITE}llms.txt">',
        '<meta name="theme-color" content="#f4f6f8">',
        '<meta property="og:type" content="website">',
        '<meta property="og:site_name" content="Leaf">',
        f'<meta property="og:url" content="{page["url"]}">',
        f'<meta property="og:title" content="{esc(page["title"])}">',
        f'<meta property="og:description" content="{esc(page["og_description"])}">',
        f'<meta property="og:image" content="{SITE}images/og.png">',
        '<meta property="og:image:width" content="1200">',
        '<meta property="og:image:height" content="630">',
        '<meta property="og:image:alt" content="Leaf showing a book in two-column layout">',
        f'<meta property="og:locale" content="{page["og_locale"]}">',
        *locales,
        '<meta name="twitter:card" content="summary_large_image">',
        f'<meta name="twitter:title" content="{esc(page["title"])}">',
        f'<meta name="twitter:description" content="{esc(page["og_description"])}">',
        f'<meta name="twitter:image" content="{SITE}images/og.png">',
        f'<link rel="icon" type="image/png" sizes="64x64" href="{page["base"]}images/favicon.png">',
        f'<link rel="apple-touch-icon" href="{page["base"]}images/apple-touch-icon.png">',
        ld(app),
        ld(faq_ld),
    ])


def sitemap():
    links = "".join(f'\n    <xhtml:link rel="alternate" hreflang="{p["html_lang"]}" href="{p["url"]}"/>' for p in PAGES.values())
    links += f'\n    <xhtml:link rel="alternate" hreflang="x-default" href="{SITE}"/>'
    urls = "".join(f"\n  <url>\n    <loc>{p['url']}</loc>\n    <lastmod>{TODAY.isoformat()}</lastmod>{links}\n  </url>" for p in PAGES.values())
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
            f'xmlns:xhtml="http://www.w3.org/1999/xhtml">{urls}\n</urlset>\n')


def webp_shots():
    """截图转 WebP：缺了或比 PNG 旧才转（需要 cwebp，brew install webp）"""
    import shutil, subprocess
    images = ROOT / "docs/images"
    for png in sorted(images.glob("reading*.png")) + sorted(images.glob("toc*.png")):
        webp = png.with_suffix(".webp")
        if webp.exists() and webp.stat().st_mtime >= png.stat().st_mtime:
            continue
        assert shutil.which("cwebp"), "cwebp not found: brew install webp"
        subprocess.run(["cwebp", "-quiet", "-q", "85", "-m", "6", str(png), "-o", str(webp)], check=True)


def main():
    webp_shots()
    template = TEMPLATE.read_text()
    for lang, page in PAGES.items():
        body = localize(template, lang)
        out = (body
               .replace("{{HTML_LANG}}", page["html_lang"])
               .replace("{{BASE}}", page["base"])
               .replace("{{LANG_TOGGLE}}", language_menu(lang))
               .replace("{{SHOT}}", page["shot"])
               .replace("{{SHOT_ALT}}", html.escape(page["shot_alt"], quote=True))
               .replace("{{TOC_SHOT}}", page["toc_shot"])
               .replace("{{TOC_SHOT_ALT}}", html.escape(page["toc_shot_alt"], quote=True))
               .replace("{{VERSION}}", VERSION)
               .replace("{{UPDATED}}", TODAY.isoformat())
               .replace("{{UPDATED_EN}}", page["updated"])
               .replace("{{UPDATED_ZH}}", page["updated"])
               .replace("{{UPDATED_L}}", page["updated"]))
        out = out.replace("{{HEAD}}", head(lang, page, faq_items(out)))
        # 截图在页面里用 WebP（PNG 留给 OG 和结构化数据），体积约为 PNG 的五分之一
        out = re.sub(r'src="([^"]*images/(?:reading|toc)[^"]*)\.png"', r'src="\1.webp"', out)
        assert "{{" not in out and "<span lang=" not in out, lang
        page["out"].parent.mkdir(parents=True, exist_ok=True)
        page["out"].write_text(out)
        print(f"{lang}: {page['out'].relative_to(ROOT)} ({len(out):,} bytes, {len(faq_items(out))} FAQ)")
    (ROOT / "docs/sitemap.xml").write_text(sitemap())
    print("sitemap: docs/sitemap.xml")
    sys.dont_write_bytecode = True
    import alternatives  # the unlinked “alternative to X” pages; see alternatives.py
    alternatives.build()


if __name__ == "__main__":
    main()
