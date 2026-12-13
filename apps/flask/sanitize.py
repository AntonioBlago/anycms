"""Gepullte Inhalte bereinigen, bevor die Seite sie mit ``|safe`` ausgibt.

Python-Markdown mit ``extra`` versteht mehr als die CommonMark-Pruefung in
Visibly (attr_list, Inline-HTML, Fussnoten). Deshalb wird hier, an der Senke,
das fertige HTML bereinigt (Karte 1645). Die Allowlist ist dieselbe wie beim
Push-Weg in Visibly; sie steht ausschliesslich in ``sanitize_allowlist.json``
neben dieser Datei, eine byte-gleiche Kopie der Referenz
``.github/sanitize-allowlist.json``. Im Code steht keine eigene Liste.

nh3 ist Pflicht: ohne nh3 startet der Starter nicht, statt still unbereinigt
auszuliefern.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import nh3

_ALLOWLIST = json.loads(
    (Path(__file__).resolve().parent / "sanitize_allowlist.json").read_text(encoding="utf-8")
)

TAGS: set[str] = set(_ALLOWLIST["tags"])
ATTRIBUTES: dict[str, set[str]] = {tag: set(attr) for tag, attr in _ALLOWLIST["attributes"].items()}
STYLE_PROPERTIES: set[str] = set(_ALLOWLIST["style_properties"])
URL_SCHEMES: set[str] = set(_ALLOWLIST["url_schemes"])

# Ruecksprung aus einer Fussnote. Sein Ziel, die id am hochgestellten Zeichen,
# faellt mit dem nicht erlaubten Tag weg; der Link liefe dann ins Leere.
_RUECKSPRUNG = re.compile(r'(?:&nbsp;| )?<a href="#(fnref[^"]*)"[^>]*>.*?</a>', re.S)
_ID = re.compile(r'\sid="([^"]*)"')


def nur_nh3(html: str | None) -> str:
    """Nur der nh3-Lauf mit der Allowlist. ``post_lesen`` ruft ihn als letzten
    Schritt nach den eigenen Regex noch einmal auf (Karte 1645, B1): nh3 vor
    0.3.7 maskiert ``>`` in Attributwerten nicht, und die Regex schneiden dort."""
    return nh3.clean(
        html or "",
        tags=TAGS,
        attributes=ATTRIBUTES,
        url_schemes=URL_SCHEMES,
        link_rel=None,
        filter_style_properties=STYLE_PROPERTIES,
    )


def bereinigen(html: str | None) -> str:
    """HTML auf die Allowlist des Push-Wegs reduzieren."""
    sauber = nur_nh3(html)
    ids = set(_ID.findall(sauber))
    return _RUECKSPRUNG.sub(lambda m: m.group(0) if m.group(1) in ids else "", sauber)
