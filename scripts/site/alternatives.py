#!/usr/bin/env python3
"""Builds the "alternative to X" pages: docs/alternatives/<slug>/ and docs/<lang>/alternatives/<slug>/.

These pages are for search engines. They are listed in docs/sitemap.xml and in one line of
docs/llms.txt, and nothing on the site links to them; do not add them to the navigation or footer.
Every visitor and crawler gets the same page.

    scripts/site/alternatives/data.json      competitor facts, sources, check date, English and Chinese text
    scripts/site/alternatives/template.html  page layout
    scripts/site/alternatives/i18n/<lang>.json  the other six languages, keyed by the English text

The look comes from the home page: its <style> blocks, stylesheet links, language button, version,
"last updated" date, download link and SoftwareApplication JSON-LD are read from docs/<lang>/index.html,
so run this after the home pages are built. build.py calls it at the end; it also runs on its own:

    python3 scripts/site/alternatives.py

Every claim about another product in data.json needs a source in that page's "sources" and a fresh
"checked" date. A missing translation stops the build; nothing falls back to English.
"""
import datetime
import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent / "alternatives"
DOCS = ROOT / "docs"

# Same eight languages, folders and order as the home page.
LANGS = {
    "en":      dict(dir="",         html="en",      og="en_US", name="English"),
    "zh":      dict(dir="zh/",      html="zh-Hans", og="zh_CN", name="简体中文"),
    "zh-Hant": dict(dir="zh-hant/", html="zh-Hant", og="zh_TW", name="繁體中文"),
    "ja":      dict(dir="ja/",      html="ja",      og="ja_JP", name="日本語"),
    "ko":      dict(dir="ko/",      html="ko",      og="ko_KR", name="한국어"),
    "fr":      dict(dir="fr/",      html="fr",      og="fr_FR", name="Français"),
    "de":      dict(dir="de/",      html="de",      og="de_DE", name="Deutsch"),
    "es":      dict(dir="es/",      html="es",      og="es_ES", name="Español"),
}
MONTHS = {
    "en": "January February March April May June July August September October November December".split(),
    "fr": "janvier février mars avril mai juin juillet août septembre octobre novembre décembre".split(),
    "de": "Januar Februar März April Mai Juni Juli August September Oktober November Dezember".split(),
    "es": "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(),
}
# Text every page shares. {app} is this app, {x} the other product.
UI = {
    "home": ["{app} home page", "{app} 主页"],
    "download": ["Download {app}", "下载 {app}"],
    "see_all": ["See everything {app} does", "看看 {app} 的全部功能"],
    "eyebrow": ["{app} · free and open source", "{app} · 免费开源"],
    "who": ["Who this page is for", "这一页写给谁"],
    "table": ["{app} and {x} side by side", "{app} 与 {x} 对照"],
    "points": ["What {app} does differently", "{app} 的不同之处"],
    "better": ["Where {x} is the better choice", "哪些情况更适合用 {x}"],
    "cta": ["Try {app}", "试试 {app}"],
    "cta_lead": ["Free and open source. The home page has screenshots, install steps and the full feature list.",
                 "免费开源。主页有截图、安装步骤和完整功能。"],
    "faq": ["Questions", "常见问题"],
    "checked": ["Checked on {date} against {sources}.", "{date}核对，依据：{sources}。"],
    "and": [" and ", "、"],
    "comma": [", ", "、"],
    "trademark": ["The product names mentioned here ({names}) belong to their owners. {app} is an independent project and is not affiliated with them.",
                  "文中提到的产品名称（{names}）归各自所有者所有。{app} 是独立项目，与它们没有关联。"],
    "footer": ["{app} is open source under the GPL-3.0", "{app} 以 GPL-3.0 协议开源"],
    "made": ["Made by", "作者"],
    "version": ["Version {version}", "版本 {version}"],
    "updated": ["Last updated", "最后更新"],
}


def local_date(iso, lang):
    d = datetime.date.fromisoformat(iso)
    if lang in ("zh", "zh-Hant"):
        return f"{d.year} 年 {d.month} 月 {d.day} 日"
    return {
        "en": lambda: f"{d.day} {MONTHS['en'][d.month - 1]} {d.year}",
        "ja": lambda: f"{d.year}年{d.month}月{d.day}日",
        "ko": lambda: f"{d.year}년 {d.month}월 {d.day}일",
        "fr": lambda: f"{d.day} {MONTHS['fr'][d.month - 1]} {d.year}",
        "de": lambda: f"{d.day}. {MONTHS['de'][d.month - 1]} {d.year}",
        "es": lambda: f"{d.day} de {MONTHS['es'][d.month - 1]} de {d.year}",
    }[lang]()


def strings(node, out):
    """Every [English, Chinese] pair in the data, in order."""
    if isinstance(node, list) and len(node) == 2 and all(isinstance(s, str) for s in node):
        out.append(node)
    elif isinstance(node, list):
        for item in node:
            strings(item, out)
    elif isinstance(node, dict):
        for key, item in node.items():
            if key not in ("slug", "name", "url", "names"):
                strings(item, out)
    return out


class Site:
    def __init__(self):
        self.data = json.loads((HERE / "data.json").read_text())
        self.template = (HERE / "template.html").read_text()
        self.app = self.data["app"]
        self.site = f"https://chengffei.github.io/{self.data['repo']}/"
        self.homes = {lang: (DOCS / p["dir"] / "index.html").read_text() for lang, p in LANGS.items()}
        self.tables = {}
        needed = [pair[0] for pair in strings(self.data["pages"], []) + list(UI.values())]
        for lang in LANGS:
            if lang in ("en", "zh"):
                continue
            table = json.loads((HERE / "i18n" / f"{lang}.json").read_text())
            missing = [s for s in needed if s not in table]
            assert not missing, f"{lang}: {len(missing)} untranslated, first: {missing[0][:80]!r}"
            self.tables[lang] = table

    def t(self, pair, lang, **values):
        text = pair[0] if lang == "en" else pair[1] if lang == "zh" else self.tables[lang][pair[0]]
        for key, value in values.items():
            text = text.replace("{" + key + "}", value)
        return text

    def url(self, lang, slug):
        return f"{self.site}{LANGS[lang]['dir']}alternatives/{slug}/"

    # What the home page of the same language already has.
    def from_home(self, lang):
        page = self.homes[lang]
        base = ("../" if LANGS[lang]["dir"] else "") + "../../"  # from the page to docs/
        home = base + LANGS[lang]["dir"]
        style = "\n".join(
            [re.sub(r'href="(?!https?:)', f'href="{home}', tag) for tag in re.findall(r'<link rel="stylesheet"[^>]*>', page)]
            + re.findall(r"<style>.*?</style>", page, re.S))
        apps = [json.loads(block) for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', page, re.S)]
        app_ld = next(block for block in apps if block.get("@type") == "SoftwareApplication")
        download = re.search(r'<a class="btn btn-primary" href="([^"]+)"', page).group(1)
        if not download.startswith("http"):
            download = home + download
        return dict(
            base=base, home=home, style=style, app_ld=app_ld, download=download,
            version=app_ld["softwareVersion"],
            updated=re.findall(r'<time datetime="([^"]+)"', page)[-1],
            og_image=re.search(r'<meta property="og:image" content="([^"]+)"', page).group(1),
            summary=re.search(r'<summary class="lang-toggle".*?</summary>', page, re.S).group(0),
            github=f"https://github.com/chengffei/{self.data['repo']}",
        )

    def menu(self, lang, slug, summary):
        links = []
        for other, p in LANGS.items():
            mark = ' aria-current="page"' if other == lang else ""
            links.append(f'<a href="{self.url(other, slug)}" hreflang="{p["html"]}" lang="{p["html"]}"{mark}>{p["name"]}</a>')
        return f'<details class="langs">{summary}<div class="langs-menu">' + "".join(links) + "</div></details>"

    def head(self, lang, page, home, faq):
        esc = lambda s: html.escape(s, quote=True)
        title, description = self.t(page["meta_title"], lang), self.t(page["description"], lang)
        url = self.url(lang, page["slug"])
        faq_ld = {
            "@context": "https://schema.org", "@type": "FAQPage", "inLanguage": LANGS[lang]["html"],
            "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq],
        }
        ld = lambda d: '<script type="application/ld+json">\n' + json.dumps(d, ensure_ascii=False, indent=2) + "\n</script>"
        icons = home["base"] + "images/"
        return "\n".join([
            f"<title>{esc(title)}</title>",
            f'<meta name="description" content="{esc(description)}">',
            f'<link rel="canonical" href="{url}">',
            *[f'<link rel="alternate" hreflang="{p["html"]}" href="{self.url(l, page["slug"])}">' for l, p in LANGS.items()],
            f'<link rel="alternate" hreflang="x-default" href="{self.url("en", page["slug"])}">',
            '<meta property="og:type" content="website">',
            f'<meta property="og:site_name" content="{esc(self.app)}">',
            f'<meta property="og:url" content="{url}">',
            f'<meta property="og:title" content="{esc(title)}">',
            f'<meta property="og:description" content="{esc(description)}">',
            f'<meta property="og:image" content="{home["og_image"]}">',
            f'<meta property="og:locale" content="{LANGS[lang]["og"]}">',
            *[f'<meta property="og:locale:alternate" content="{p["og"]}">' for l, p in LANGS.items() if l != lang],
            '<meta name="twitter:card" content="summary_large_image">',
            f'<meta name="twitter:title" content="{esc(title)}">',
            f'<meta name="twitter:description" content="{esc(description)}">',
            f'<meta name="twitter:image" content="{home["og_image"]}">',
            f'<link rel="icon" type="image/png" sizes="64x64" href="{icons}favicon.png">',
            f'<link rel="apple-touch-icon" href="{icons}apple-touch-icon.png">',
            ld(home["app_ld"]),
            ld(faq_ld),
        ])

    def render(self, lang, page):
        esc = html.escape
        home = self.from_home(lang)
        x = page["name"]
        t = lambda pair, **values: esc(self.t(pair, lang, app=self.app, x=x, **{"version": home["version"], **values}), quote=False)
        ui = lambda key, **values: t(UI[key], **values)
        rows = "".join("<tr>" + "".join(f"<td>{t(cell)}</td>" for cell in row) + "</tr>" for row in page["table"])
        points = "".join(f'<div class="card"><h3>{t(h)}</h3><p>{t(p)}</p></div>' for h, p in page["points"])
        better = "".join(f"<li>{t(item)}</li>" for item in page["better"])
        faq = [(self.t(q, lang), self.t(a, lang)) for q, a in page["faq"]]
        faq_html = "".join(f"<details><summary>{esc(q, quote=False)}</summary><p>{esc(a, quote=False)}</p></details>" for q, a in faq)
        links = [f'<a href="{s["url"]}" rel="nofollow">{t(s["label"])}</a>' for s in page["sources"]]
        joined = ui("comma").join(links[:-1]) + (ui("and") if len(links) > 1 else "") + links[-1]
        checked = self.t(UI["checked"], lang, date=local_date(page.get("checked", self.data["checked"]), lang), sources=joined)
        names = page.get("names", [x])
        name_list = self.t(UI["comma"], lang).join(names[:-1]) + (self.t(UI["and"], lang) if len(names) > 1 else "") + names[-1]
        fields = {
            "HTML_LANG": LANGS[lang]["html"],
            "SITE_STYLE": home["style"],
            "BASE": home["base"], "HOME": home["home"], "DOWNLOAD": home["download"], "GITHUB": home["github"],
            "APP": self.app, "X": esc(x),
            "LANG_MENU": self.menu(lang, page["slug"], home["summary"]),
            "UI_HOME": ui("home"), "UI_DOWNLOAD": ui("download"), "UI_SEE_ALL": ui("see_all"), "UI_EYEBROW": ui("eyebrow"),
            "UI_WHO": ui("who"), "UI_TABLE": ui("table"), "UI_POINTS": ui("points"), "UI_BETTER": ui("better"),
            "UI_CTA": ui("cta"), "UI_CTA_LEAD": ui("cta_lead"), "UI_FAQ": ui("faq"),
            "UI_FOOTER": ui("footer"), "UI_MADE": ui("made"), "UI_VERSION": ui("version", version=home["version"]),
            "UI_UPDATED": ui("updated"),
            "TITLE": t(page["title"]), "LEAD": t(page["lead"]), "WHO": t(page["who"]),
            "ROWS": rows, "POINTS": points, "BETTER": better, "FAQ": faq_html,
            "CHECKED": checked + (" " + t(page["note"]) if page.get("note") else ""),
            "TRADEMARK": self.t(UI["trademark"], lang, names=esc(name_list), app=self.app),
            "UPDATED_ISO": home["updated"], "UPDATED": local_date(home["updated"], lang),
            "HEAD": self.head(lang, page, home, faq),
        }
        out = self.template
        for key, value in fields.items():
            out = out.replace("{{" + key + "}}", value)
        assert "{{" not in out, re.search(r"\{\{[^}]*\}\}", out).group(0)
        return out

    def sitemap_entries(self):
        lastmod = self.data["checked"]
        out = []
        for page in self.data["pages"]:
            links = "".join(f'\n    <xhtml:link rel="alternate" hreflang="{p["html"]}" href="{self.url(l, page["slug"])}"/>' for l, p in LANGS.items())
            links += f'\n    <xhtml:link rel="alternate" hreflang="x-default" href="{self.url("en", page["slug"])}"/>'
            out += [f"\n  <url>\n    <loc>{self.url(l, page['slug'])}</loc>\n    <lastmod>{lastmod}</lastmod>{links}\n  </url>" for l in LANGS]
        return "".join(out)

    def build(self):
        for page in self.data["pages"]:
            for lang, p in LANGS.items():
                out = DOCS / p["dir"] / "alternatives" / page["slug"] / "index.html"
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_text(self.render(lang, page))
            print(f"alternatives/{page['slug']}: {len(LANGS)} languages")
        # Sitemap: replace our entries, keep the home pages' as build.py wrote them.
        sitemap = DOCS / "sitemap.xml"
        text = re.sub(r"\n  <url>\n    <loc>[^<]*/alternatives/[^<]*</loc>.*?</url>", "", sitemap.read_text(), flags=re.S)
        sitemap.write_text(text.replace("\n</urlset>", self.sitemap_entries() + "\n</urlset>"))
        # llms.txt: one line with the English URLs, for LLM crawlers; no other mention.
        llms = DOCS / "llms.txt"
        line = "- Alternative pages: " + ", ".join(f"[{self.app} as an alternative to {p['name']}]({self.url('en', p['slug'])})" for p in self.data["pages"])
        text = re.sub(r"\n- Alternative pages: [^\n]*", "", llms.read_text()).rstrip("\n")
        llms.write_text(text + "\n" + line + "\n")
        print(f"sitemap and llms.txt: {len(self.data['pages']) * len(LANGS)} URLs")


def build():
    Site().build()


if __name__ == "__main__":
    build()
