#!/bin/sh
# Baut das Upload-ZIP für "Plugins > Installieren > Plugin hochladen": ein
# Ordner ai-automation-connector/ mit genau der Plugin-Datei, sonst nichts.
# Ohne den Ordner hängt der Plugin-Ordner vom Namen des ZIPs ab, und ein Update
# ersetzt nicht mehr das installierte Plugin. Dasselbe Skript nutzen
# .github/workflows/release.yml (Tag wordpress-v*) und die CI.
#
#   sh apps/wordpress/build-zip.sh <ziel.zip> [version]
#       bauen und prüfen; mit Version (aus dem Tag) muss der Plugin-Header passen
#   sh apps/wordpress/build-zip.sh --check <datei.zip>
#       nur prüfen, ob ein fertiges ZIP genau diesen Inhalt hat
set -eu

ORDNER=ai-automation-connector
DATEI=ai-automation-connector.php
ERWARTET="$ORDNER/$DATEI"

pruefe() {
  inhalt=$(unzip -Z1 "$1")
  if [ "$inhalt" != "$ERWARTET" ]; then
    echo "Falscher Inhalt in $1, erwartet genau $ERWARTET, gefunden:" >&2
    echo "$inhalt" >&2
    exit 1
  fi
}

if [ $# -lt 1 ]; then
  echo "Aufruf: sh $0 <ziel.zip> [version] | --check <datei.zip>" >&2
  exit 2
fi

if [ "$1" = "--check" ]; then
  pruefe "${2:?Aufruf: --check <datei.zip>}"
  echo "ok: $2 enthält genau $ERWARTET"
  exit 0
fi

quelle="$(cd "$(dirname "$0")" && pwd)/$DATEI"
version=$(sed -n 's/^ \* Version: *//p' "$quelle" | tr -d '\r')
if [ -n "${2:-}" ] && [ "$2" != "$version" ]; then
  echo "Version $2 passt nicht zum Plugin-Header ($version)" >&2
  exit 1
fi

arbeit=$(mktemp -d)
trap 'rm -rf "$arbeit"' EXIT
mkdir "$arbeit/$ORDNER"
cp "$quelle" "$arbeit/$ORDNER/"
# -D: keine eigenen Ordner-Einträge, -X: keine Dateisystem-Extras.
(cd "$arbeit" && zip -q -X -D plugin.zip "$ERWARTET")
mv -f "$arbeit/plugin.zip" "$1"
pruefe "$1"
echo "ok: $1 enthält genau $ERWARTET (Version $version)"
