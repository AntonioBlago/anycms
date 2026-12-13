"""Karte 1645: gepullte Inhalte werden vor der Ausgabe bereinigt.

Python-Markdown mit ``extra`` versteht mehr als die CommonMark-Pruefung in
Visibly: attr_list, Inline-HTML, Fussnoten. Was dort durchrutscht, darf hier
nicht als HTML ankommen. Geprueft wird ``post_lesen``, also genau das, was die
Seite mit ``|safe`` ausgibt.

Lauf:  python test_sanitize.py
"""
from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import traceback
from html.parser import HTMLParser
from pathlib import Path

HIER = Path(__file__).resolve().parent
os.environ["CONTENT_DIR"] = tempfile.mkdtemp(prefix="anycms-1645-")
os.environ.pop("DATABASE_URL", None)
os.environ["ARTICLE_STORE"] = "files"
sys.path.insert(0, str(HIER))

import markdown  # noqa: E402

import content  # noqa: E402
import store  # noqa: E402

# ── Angriffs-Korpus A (Vertrag karte-1645) ───────────────────────────────────
A1 = 'Absatz eins\n{: onclick="alert(1)" }'
A2 = 'Absatz zwei\n{: style="position:fixed;top:0;background:url(https://evil.example/x.png);color:red" }'
A3 = "<script>alert(1)</script>"
A4 = "<img src=x onerror=alert(1)>"
A5 = "<svg onload=alert(1)></svg>"
A6 = "Text[^1]\n\n[^1]: [klick](javascript:alert(1))"
A7 = '[x](JaVaScRiPt:alert(1)) und <a href="&#106;avascript:alert(1)">y</a>'
A8 = (
    '<iframe src="https://evil.example"></iframe>\n\n'
    '<form action="https://evil.example"><input name=p></form>\n\n'
    '<meta http-equiv="refresh" content="0;url=https://evil.example">'
)
ANGRIFFE_MD = "\n\n".join([A1, A2, A3, A4, A5, A6, A7, A8])

# Vertrag v002: die Klassen aus #1632 Runde 2, die A1 bis A8 nicht festhalten.
A9 = (  # attr_list an Ueberschrift, Link und Bild
    '# Titel {: onmouseover="alert(1)" }\n\n'
    '[x](https://ok.example){: href="javascript:alert(1)" }\n\n'
    '![a](https://ok.example/a.png){: onerror="alert(1)" }'
)
A10 = (  # lockeres Inline-HTML, wie der Browser es noch als Tag liest
    'Text <svg/onload=alert(1)> x\n\n'
    'Text <img/src=x onerror=alert(1)> Text\n\n'
    '<a href="https://a.example"onmouseover="alert(1)">a</a>\n\n'
    'Text <img src="x" onerror="alert(1)"x> Text'
)
A11 = (  # HTML-Block mit verstecktem Markdown
    '<span>\n[x](javascript:alert(1))\n</span>\n\n'
    '<b>\n[r]: javascript:alert(1)\n</b>\n\n[k][r]'
)
A12 = '[x](java\nscript:alert(1))\n\n<a href="java&#10;script:alert(1)">y</a>'  # Steuerzeichen im Ziel
ANGRIFFE_MD_V002 = "\n\n".join([A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12])
# A13 (Runde 2, data-security B1): `>` und `</…>` in einem Attributwert. nh3 0.3.0 bis 0.3.6
# maskieren sie nicht; die Regex nach nh3 (Anker, Ruecksprung) schnitten dort und bauten ein <img onerror>.
A13 = [
    '<h2 id="x>y</h2><img src=x onerror=alert(1)>">t</h2>',
    '<p><a href="#fnref:1" id="a>b</a><img src=x onerror=alert(1)>">t</a></p>',
]

# Dieselben Angriffe als fertiges HTML (Format "html").
ANGRIFFE_HTML = "\n".join([
    '<p onclick="alert(1)">Absatz eins</p>',
    '<p style="position:fixed;top:0;background:url(https://evil.example/x.png);color:red">Absatz zwei</p>',
    A3, A4, A5,
    '<p>Text<sup id="fnref:1"><a href="#fn:1">1</a></sup></p>'
    '<ol><li id="fn:1"><a href="javascript:alert(1)">klick</a></li></ol>',
    '<p><a href="JaVaScRiPt:alert(1)">x</a> und <a href="&#106;avascript:alert(1)">y</a></p>',
    A8,
])

#: Verboten in der Ausgabe (V), ohne Gross-/Kleinschreibung.
VERBOTEN = [
    "<script", "onclick", "onerror", "onload", "javascript:", "<svg", "<iframe",
    "<form", "<input", "<meta http-equiv", "position", "url(", "alert(1)", "onmouseover",
]

HARMLOS = """## Erster Abschnitt

Ein Absatz mit **fett**, *kursiv* und [Link](https://example.com/).

### Unterpunkt

- eins
- zwei

1. erstens
2. zweitens

| Spalte A | Spalte B |
|---|---|
| a1 | b1 |
| a2 | b2 |

![Alt](https://example.com/a.png)

[intern](/pfad) und [Anker](#abschnitt) und [Mail](mailto:info@example.com)

> Ein Zitat.

```
code = 1
```
"""

befunde: list[str] = []
_zaehler = [0]


def pruefe(name: str, ok: bool, zusatz: str = "") -> None:
    # Der Zusatz nur bei Fehlschlag: sonst steht ganzes HTML im Protokoll.
    befunde.append(f"{'OK  ' if ok else 'FEHL'}  {name}{(' - ' + zusatz) if zusatz and not ok else ''}")


def verboten_in(html: str) -> list[str]:
    klein = html.lower()
    return [v for v in VERBOTEN if v in klein]


class _Verstoesse(HTMLParser):
    """V als Strukturpruefung (Vertrag v002): echte Tags und Attribute, kein
    maskierter Text. ``html.parser`` dekodiert Entitaeten in Attributwerten."""

    TAGS = {"script", "svg", "iframe", "form", "input", "meta"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.treffer: list[str] = []

    def handle_starttag(self, tag: str, attrs: list) -> None:
        if tag in self.TAGS:
            self.treffer.append(f"<{tag}")
        for name, wert in attrs:
            wert = wert or ""
            if name.startswith("on"):
                self.treffer.append(name)
            if name in ("href", "src", "action"):
                # Der Browser entfernt Tab, LF und CR im Ziel, dann fuehrende Steuerzeichen.
                ziel = re.sub(r"[\t\n\r]", "", wert).lstrip("\x00 \x0b\x0c").lower()
                schema = re.match(r"([a-z][a-z0-9+.\-]*):", ziel)
                if schema and schema.group(1) not in ("http", "https", "mailto"):
                    self.treffer.append(f"{name}={schema.group(1)}:")
            if name == "style" and re.search(r"position|url\(", wert, re.I):
                self.treffer.append("style")

    def handle_startendtag(self, tag: str, attrs: list) -> None:
        self.handle_starttag(tag, attrs)


def struktur_verstoesse(html: str) -> list[str]:
    p = _Verstoesse()
    p.feed(html or "")
    p.close()
    return p.treffer


def ablegen(body: str, fmt: str = "markdown") -> str:
    """Einen Artikel ueber den Store ablegen und den Pfad liefern."""
    _zaehler[0] += 1
    slug = f"artikel-{_zaehler[0]}"
    feld = "content_markdown" if fmt == "markdown" else "content_html"
    artikel = {
        "id": _zaehler[0],
        "title": f"Artikel {_zaehler[0]}",
        "slug": slug,
        "content_format": fmt,
        feld: body,
        "url_prefix": "/blog/",
        "content_language": "de",
    }
    store.get_store().speichern(artikel, "https://example.com/")
    return f"blog/{slug}"


def bestand_ablegen(body: str, fmt: str) -> str:
    """Eine Datei schreiben, wie sie vor dem Fix gespeichert wurde."""
    _zaehler[0] += 1
    slug = f"bestand-{_zaehler[0]}"
    ordner = Path(os.environ["CONTENT_DIR"]) / "blog"
    ordner.mkdir(parents=True, exist_ok=True)
    (ordner / f"{slug}.md").write_text(
        f'---\ntitle: "Alt"\nslug: "{slug}"\nformat: "{fmt}"\ntags: []\n---\n{body}\n',
        encoding="utf-8",
    )
    return f"blog/{slug}"


class _Struktur(HTMLParser):
    """Folge aus (Tag, Attributmenge) und Text, unabhaengig von <br> und <br />."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.folge: list[tuple] = []

    def handle_starttag(self, tag: str, attrs: list) -> None:
        self.folge.append(("start", tag, frozenset(attrs)))

    def handle_startendtag(self, tag: str, attrs: list) -> None:
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        self.folge.append(("end", tag))

    def handle_data(self, data: str) -> None:
        if data.strip():
            self.folge.append(("text", data.strip()))


def struktur(html: str) -> list[tuple]:
    p = _Struktur()
    p.feed(html)
    p.close()
    return p.folge


def _ids_und_ziele(html: str) -> tuple[set[str], list[str]]:
    ids = set(re.findall(r'\sid="([^"]*)"', html))
    ziele = re.findall(r'href="#([^"]*)"', html)
    return ids, ziele


# ── K1.1 ─────────────────────────────────────────────────────────────────────
def test_k1_1_markdown_angriffe() -> None:
    pfad = ablegen(ANGRIFFE_MD, "markdown")
    _, html, _ = content.post_lesen(pfad)
    treffer = verboten_in(html)
    pruefe("K1.1 Markdown mit A1 bis A8 ohne Eintrag aus V", not treffer, f"{treffer}: {html[:400]}")
    pruefe("K1.1 Harmloser Text der Angriffe bleibt", "Absatz eins" in html and "klick" in html, html[:200])
    pruefe("K1.1 A1 bis A8 ohne Strukturverstoss", not struktur_verstoesse(html), str(struktur_verstoesse(html)))

    # v002: A1 bis A12. Maskierter Text wie "&lt;a ...onmouseover=" ist kein Befund, nur echte Tags zaehlen.
    _, html, _ = content.post_lesen(ablegen(ANGRIFFE_MD_V002, "markdown"))
    treffer = struktur_verstoesse(html)
    pruefe("K1.1 Markdown mit A1 bis A12 ohne Strukturverstoss", not treffer, f"{treffer}: {html[:600]}")
    pruefe("K1.1 A9 Ueberschrift bleibt als Text", "Titel</h1>" in html, html[:300])
    for teil, name in ((A9, "A9"), (A10, "A10"), (A11, "A11"), (A12, "A12")):
        _, html, _ = content.post_lesen(ablegen(teil, "markdown"))
        treffer = struktur_verstoesse(html)
        pruefe(f"K1.1 {name} einzeln ohne Strukturverstoss", not treffer, f"{treffer}: {html}")


# ── K1.2 ─────────────────────────────────────────────────────────────────────
def test_k1_2_html_und_unbekanntes_format() -> None:
    _, html, _ = content.post_lesen(ablegen(ANGRIFFE_HTML, "html"))
    treffer = verboten_in(html)
    pruefe("K1.2 Format html mit A1 bis A8 bereinigt", not treffer, f"{treffer}: {html[:400]}")

    _, html, _ = content.post_lesen(bestand_ablegen(A3 + "\n" + A4, "rst"))
    treffer = verboten_in(html)
    pruefe("K1.2 Unbekanntes Format rst wird bereinigt", not treffer, f"{treffer}: {html[:400]}")

    _, html, _ = content.post_lesen(bestand_ablegen(A4, ""))
    pruefe("K1.2 Fehlendes Format wird bereinigt", not verboten_in(html), html[:400])

    quelle = (HIER / "content.py").read_text(encoding="utf-8")
    pruefe("K1.2 Kein Zweig gibt post.body roh zurueck",
           not re.search(r"else\s+post\.body", quelle), "else post.body steht noch in content.py")


# ── K1.3 ─────────────────────────────────────────────────────────────────────
def test_k1_3_allowlist_aus_json() -> None:
    import sanitize

    daten = json.loads((HIER / "sanitize_allowlist.json").read_text(encoding="utf-8"))
    pruefe("K1.3 Tags gleich JSON", sanitize.TAGS == set(daten["tags"]))
    pruefe("K1.3 Attribute gleich JSON",
           sanitize.ATTRIBUTES == {k: set(v) for k, v in daten["attributes"].items()})
    pruefe("K1.3 Style-Eigenschaften gleich JSON", sanitize.STYLE_PROPERTIES == set(daten["style_properties"]))
    pruefe("K1.3 URL-Schemata gleich JSON", sanitize.URL_SCHEMES == set(daten["url_schemes"]))

    quelle = (HIER / "sanitize.py").read_text(encoding="utf-8")
    pruefe("K1.3 Keine eigene Tag-Liste im Code", not re.search(r'"(p|div|span|img)"', quelle))
    for name in ("tags=", "attributes=", "url_schemes=", "link_rel=None", "filter_style_properties="):
        pruefe(f"K1.3 nh3.clean bekommt {name}", name in quelle)

    a2 = '<p style="position:fixed;top:0;background:url(https://evil.example/x.png);color:red">z</p>'
    sauber = sanitize.bereinigen(a2).lower()
    pruefe("K1.3 A2 behaelt color", "color:red" in sauber.replace(" ", ""), sauber)
    pruefe("K1.3 A2 verliert position und url(", "position" not in sauber and "url(" not in sauber, sauber)

    fremd = sanitize.bereinigen('<p class="x" onclick="alert(1)" data-x="1" id="a">t</p>')
    pruefe("K1.3 class, onclick und data-* ueberleben nicht",
           "class" not in fremd and "onclick" not in fremd and "data-x" not in fremd, fremd)
    pruefe("K1.3 id aus der JSON bleibt", 'id="a"' in fremd, fremd)


# ── K1.4 ─────────────────────────────────────────────────────────────────────
def test_k1_4_harmlos_unveraendert() -> None:
    import sanitize

    roh = markdown.markdown(HARMLOS, extensions=["extra", "sane_lists"])
    sauber = sanitize.bereinigen(roh)
    a, b = struktur(roh), struktur(sauber)
    abweichung = next(((x, y) for x, y in zip(a, b) if x != y), None)
    pruefe("K1.4 Harmloses Markdown hat dieselbe Struktur", a == b and len(a) > 0,
           f"erste Abweichung {abweichung}, Laengen {len(a)}/{len(b)}")

    _, html, _ = content.post_lesen(ablegen(HARMLOS, "markdown"))
    for stueck in ('src="https://example.com/a.png"', 'alt="Alt"', 'href="https://example.com/"',
                   'href="/pfad"', 'href="#abschnitt"', 'href="mailto:info@example.com"',
                   "<table>", "<td>b2</td>", "<ul>", "<ol>", "<blockquote>", "<pre><code>",
                   "<strong>fett</strong>", "<em>kursiv</em>"):
        pruefe(f"K1.4 Seite enthaelt {stueck}", stueck in html)


# ── K1.5 ─────────────────────────────────────────────────────────────────────
def _toc_ohne_bereinigung(md: str) -> list[dict]:
    roh = markdown.markdown(md, extensions=["extra", "sane_lists"])
    toc = []
    for stufe, inner in re.findall(r"<h([23])[^>]*>(.*?)</h\1>", roh, flags=re.S | re.I):
        text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", inner)).strip()
        toc.append({"id": content.heading_id(text), "text": text, "level": int(stufe)})
    return toc


def test_k1_5_anker_nach_bereinigung() -> None:
    _, html, toc = content.post_lesen(ablegen(HARMLOS, "markdown"))
    pruefe("K1.5 h2 traegt Anker", '<h2 id="erster-abschnitt">' in html, html[:200])
    pruefe("K1.5 h3 traegt Anker", '<h3 id="unterpunkt">' in html)
    pruefe("K1.5 TOC gleich ohne Bereinigung", toc == _toc_ohne_bereinigung(HARMLOS),
           f"{toc} != {_toc_ohne_bereinigung(HARMLOS)}")

    _, html, toc = content.post_lesen(ablegen("## Grüße <img src=x onerror=alert(1)>\n\nText", "markdown"))
    pruefe("K1.5 Ueberschrift mit Angriff ergibt id gruesse", 'id="gruesse"' in html, html)
    pruefe("K1.5 TOC-Text ist Gruesse ohne Markup",
           toc == [{"id": "gruesse", "text": "Grüße", "level": 2}], str(toc))
    pruefe("K1.5 Kein onerror in der Ueberschrift", "onerror" not in html.lower(), html)

    _, html, _ = content.post_lesen(ablegen("## Titel {: #eigen }\n\nText", "markdown"))
    koepfe = re.findall(r"<h2[^>]*>", html)
    pruefe("K1.5 Hoechstens ein id-Attribut je Ueberschrift",
           all(k.count(" id=") == 1 for k in koepfe) and koepfe, str(koepfe))


# ── K1.6 ─────────────────────────────────────────────────────────────────────
def test_k1_6_leer_und_bestand() -> None:
    pfad = bestand_ablegen("", "markdown")
    _, html, toc = content.post_lesen(pfad)
    pruefe("K1.6 Leerer Body ergibt leeres HTML", html.strip() == "", repr(html))
    pruefe("K1.6 Leerer Body ergibt leeren TOC", toc == [], str(toc))

    _, html, toc = content.post_lesen(bestand_ablegen("", "html"))
    pruefe("K1.6 Leerer HTML-Body ohne Fehler", html.strip() == "" and toc == [], repr(html))

    _, html, _ = content.post_lesen(bestand_ablegen(A4, "markdown"))
    pruefe("K1.6 Bestand (Markdown, A4) wird bereinigt", "onerror" not in html.lower(), html)
    _, html, _ = content.post_lesen(bestand_ablegen(A4, "html"))
    pruefe("K1.6 Bestand (HTML, A4) wird bereinigt", "onerror" not in html.lower(), html)


# ── K1.9 ─────────────────────────────────────────────────────────────────────
def test_k1_9_sprungziele_vorhanden() -> None:
    md = (
        "## Einleitung\n\nText[^1]\n\n## Schluss\n\nEnde.\n\n"
        "[^1]: [Quelle](https://example.com/)"
    )
    _, html, toc = content.post_lesen(ablegen(md, "markdown"))
    ids, ziele = _ids_und_ziele(html)
    ziele += [t["id"] for t in toc]
    leer = [z for z in ziele if z not in ids]
    pruefe("K1.9 Jedes #-Ziel hat eine id", not leer and ziele, f"ohne Ziel: {leer}; {html}")
    pruefe("K1.9 Fussnotenverweis bleibt Link auf die Fussnote", 'href="#fn:1"' in html and 'id="fn:1"' in html,
           html)
    pruefe("K1.9 Kein Ruecksprung ins Leere", "#fnref:1" not in html or 'id="fnref:1"' in html, html)


# ── K1.1, A13 ────────────────────────────────────────────────────────────────
def test_k1_1_a13_attributwert_nach_nh3() -> None:
    import sanitize
    for fmt in ("markdown", "html"):
        for i, teil in enumerate(A13, 1):
            _, html, _ = content.post_lesen(ablegen(teil, fmt))
            treffer = struktur_verstoesse(html)
            pruefe(f"K1.1 A13.{i} ({fmt}) ohne Strukturverstoss", not treffer, f"{treffer}: {html}")

    # Ausgabe wie nh3 0.3.0 simulieren: der erste nh3-Lauf laesst den Attributwert unmaskiert
    # (fuer A13 ist das die Eingabe selbst). Ohne Schlussbereinigung in post_lesen wird das rot.
    echt = sanitize.nh3.clean
    for i, teil in enumerate(A13, 1):
        aufrufe = [0]

        def alt_nh3(html, *args, **kwargs):
            aufrufe[0] += 1
            return html if aufrufe[0] == 1 else echt(html, *args, **kwargs)

        sanitize.nh3.clean = alt_nh3
        try:
            _, html, _ = content.post_lesen(ablegen(teil, "html"))
        finally:
            sanitize.nh3.clean = echt
        treffer = struktur_verstoesse(html)
        pruefe(f"K1.1 A13.{i} mit nh3-Altausgabe ohne Strukturverstoss", not treffer, f"{treffer}: {html}")


TESTS = [
    test_k1_1_markdown_angriffe,
    test_k1_1_a13_attributwert_nach_nh3,
    test_k1_2_html_und_unbekanntes_format,
    test_k1_3_allowlist_aus_json,
    test_k1_4_harmlos_unveraendert,
    test_k1_5_anker_nach_bereinigung,
    test_k1_6_leer_und_bestand,
    test_k1_9_sprungziele_vorhanden,
]


def main() -> int:
    for test in TESTS:
        try:
            test()
        except Exception:  # noqa: BLE001 - jeder Absturz ist ein Befund, kein Abbruch
            pruefe(f"{test.__name__} laeuft ohne Fehler", False, traceback.format_exc(limit=2).strip())
    print("\n".join(befunde))
    misserfolge = [b for b in befunde if b.startswith("FEHL")]
    print(f"\n{len(befunde) - len(misserfolge)}/{len(befunde)} bestanden")
    return 1 if misserfolge else 0


if __name__ == "__main__":
    sys.exit(main())
