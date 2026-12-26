/**
 * JSON für `<script type="application/ld+json">` (#1649). `JSON.stringify` lässt
 * `</script>` stehen und beendet damit den Block; `JSON.parse` liest die
 * Unicode-Escapes wieder als dieselben Zeichen.
 */
export function jsonLdText(daten: unknown): string {
  const json: string | undefined = JSON.stringify(daten);
  if (json === undefined) throw new TypeError('jsonLdText: Wurzel ist nicht als JSON darstellbar');
  return json.replace(/[<>&\u2028\u2029]/g, (z) => '\\u' + z.charCodeAt(0).toString(16).padStart(4, '0'));
}
