# Mündliche Noten

Eine schlanke Web-App für Lehrkräfte, um **mündliche Noten direkt im Unterricht** zu erfassen – auf dem iPad, aber auch auf jedem anderen Gerät mit aktuellem Browser.

**Datenschutz zuerst:** Alle Daten bleiben verschlüsselt auf dem eigenen Gerät. Es gibt keinen Server, kein Konto und keine Übertragung von Schülerdaten.

## Funktionen

- **Kurse** mit frei wählbarer Notenskala: Symbole (++ bis −−), Noten 1–6 (optional mit Tendenzen 1, 1−, 2+ … 5−, 6) oder Punkte 0–15
- **Kategorien mit Gewichtung** frei definierbar (z. B. Qualität 60 %, Quantität 40 %), pro Eintrag nur die passende Kategorie bewerten
- **Kachelansicht oder Sitzplan**, Markierung „noch nicht bewertet“
- **Meldungszähler** mit + und −, Vergleich mit dem Kursdurchschnitt
- **Anwesenheit** (entschuldigt / unentschuldigt) und **Notizen**, auch ohne Bewertung
- **Zufallsauswahl** – rein zufällig, wenig Meldungen bevorzugt oder wenig bewertet bevorzugt
- **Nachträgliche Erfassung** für einen anderen Tag und **Kalender** mit Unterrichtstagen
- **Halbjahre**, Übersicht und Schüleransicht mit gewichtetem Durchschnitt
- **Export als CSV und PDF**: Übersicht, alle Einträge, Auskunft je Schüler
- **Verschlüsseltes Backup**, Schuljahresabschluss (Export und Löschen)
- **Hilfe in der App** mit Erklärung der Notenberechnung
- **Offline-fähig** und als App auf dem Home-Bildschirm installierbar

## Datenschutz und Sicherheit

| | |
|---|---|
| Speicherort | ausschließlich im Browser-Speicher des Geräts (IndexedDB) |
| Verschlüsselung | AES-256-GCM, Schlüssel per PBKDF2-SHA256 (600.000 Iterationen) aus dem Passwort abgeleitet |
| Passwort | wird nie gespeichert – ohne Passwort sind die Daten nicht lesbar |
| Netzwerk | keine Verbindungen zu fremden Servern (strikte Content-Security-Policy), keine externen Bibliotheken, kein Tracking |
| Sperre | automatisch nach einstellbarer Zeit ohne Bedienung |
| Backup | verschlüsselte Datei, mit dem Passwort geschützt |

Dieses Repository enthält **nur den Programmcode**, keinerlei Schülerdaten.

> **Hinweis:** Privates Open-Source-Projekt ohne Gewähr. Ob und wie die App für dienstliche Daten eingesetzt werden darf, regeln die Vorgaben des jeweiligen Bundeslands bzw. der Schule (z. B. Genehmigung privater Endgeräte). Bitte vor dem Einsatz klären. Die Daten verarbeitet allein die Person, die die App auf ihrem Gerät nutzt – der Betreiber dieser Seite erhält keine Daten.

## Installation auf dem iPad

1. Die Adresse der App in **Safari** öffnen.
2. **Teilen → Zum Home-Bildschirm** wählen.
3. Die App **immer über das Symbol** auf dem Home-Bildschirm starten (dort sind die Daten vor der automatischen Löschung durch iOS geschützt).
4. Beim ersten Start ein Passwort festlegen.

Auf anderen Geräten funktioniert die App in jedem aktuellen Browser (Safari, Chrome, Edge, Firefox) und kann dort ebenfalls installiert werden.

## Updates

Bei einer neuen Version zeigt die App beim Start mit Internet „Neue Version verfügbar“. Die Daten bleiben erhalten. Muss das Datenformat umgestellt werden, legt die App vorher automatisch eine Sicherheitskopie an. Die Änderungen stehen in der [Versionshistorie](CHANGELOG.md).

## Technik

Reines HTML, CSS und JavaScript ohne Build-Schritt und ohne Abhängigkeiten: `index.html`, `app.js`, `pdf.js` (eigener kleiner PDF-Erzeuger), `style.css`, `sw.js` (Service Worker für Offline-Betrieb), `manifest.webmanifest`.

Lokal testen: im Ordner `python3 -m http.server 8000` starten und `http://localhost:8000` öffnen (Verschlüsselung funktioniert nur über `https://` oder `localhost`).

## Lizenz

Copyright © 2026 ThorCoding21

Dieses Programm ist freie Software: Sie können es unter den Bedingungen der **GNU General Public License**, wie von der Free Software Foundation veröffentlicht, weitergeben und/oder verändern – entweder gemäß Version 3 der Lizenz oder (nach Ihrer Wahl) jeder späteren Version.

Die Veröffentlichung erfolgt in der Hoffnung, dass das Programm nützlich ist, aber **ohne jede Gewährleistung**, sogar ohne die implizite Gewährleistung der Marktreife oder der Eignung für einen bestimmten Zweck. Details stehen in der GNU General Public License.

Der vollständige Lizenztext steht in der Datei [LICENSE](LICENSE) (maßgeblich ist die englische Originalfassung).
