# Versionshistorie – Mündliche Noten

Alle Änderungen an der App, die neueste Version steht oben.
Die Versionsnummer steht in der App unter ⚙︎ Einstellungen (ganz unten) und oben in der Hilfe.

<!-- NEUE VERSIONEN -->

## Version 1.3.2 – 17.12.2026
- **Notenskala mit Tendenzen:** Die 6+ ist wieder enthalten, alle Zwischenschritte von 1 bis 6 sind vorhanden: 1, 1−, 2+, 2, 2−, … 5−, 6+, 6 (weiterhin ohne 1+ und 6−).

## Version 1.3.1 – 17.12.2026
- Hilfe und README: neuer Abschnitt „Wann gehen Daten verloren?“ (Cache, Websitedaten, App-Symbol, privates Surfen u. a.) mit Tipps zur Absicherung.

## Version 1.3.0 – 17.12.2026
- **Hilfe in der App:** Über „?“ oben rechts (und auf dem Anmeldebildschirm) mit Anleitung zu allen Funktionen und einer ausführlichen Erklärung der Notenberechnung mit Rechenbeispiel.
- **Notizen ohne Bewertung:** Im Bewertungsfenster lässt sich eine Notiz auch ohne Bewertung speichern, auch bei fehlenden Schülern. Im Anwesenheitsmodus hat jede Kachel dafür einen 📝-Knopf. Notizen zählen nicht zur Note und erscheinen in Schüleransicht und Exporten.
- **Anwesenheit im Bewertungsfenster:** Anwesend / fehlt entschuldigt / fehlt unentschuldigt lässt sich direkt im Fenster setzen. „Speichern“ funktioniert auch ohne Bewertung oder Notiz (z. B. nur Anwesenheit oder Meldungen).
- **Meldungs-Vergleich:** Im Bewertungsfenster stehen der Ø der Meldungen je Stunde und der Vergleich mit dem Kursdurchschnitt.
- **Zufallsauswahl mit drei Arten:** rein zufällig, wenig Meldungen bevorzugt oder wenig bewertet bevorzugt. Die Auswahl wird gespeichert.
- **Update-Schutz:** Die Daten haben jetzt eine Formatnummer (2). Wird das Format bei einem Update umgestellt, legt die App vorher automatisch eine Sicherheitskopie an (⚙︎ Einstellungen). Eine ältere App-Version öffnet keine Daten einer neueren und warnt stattdessen.
- Die Kursliste zählt nur Bewertungen (ohne Notizen).
- **Open Source unter der GNU GPL v3:** Lizenzdatei, Lizenzhinweise in den Programmdateien, Hinweis zu Lizenz und Haftung in README, Hilfe und auf dem Anmeldebildschirm.

## Version 1.2.0 – 14.12.2026
- **PDF-Export** für Übersicht, alle Einträge und die Auskunft für einzelne Schüler (zusätzlich zu CSV).
- **CSV-Export überarbeitet:** Spaltenüberschriften passen jetzt zum Inhalt, jeder Abschnitt hat eine eigene Kopfzeile, alle Zellen stehen in Anführungszeichen (Kommas in Namen verschieben keine Spalten mehr).
- Schutz vor Formel-Einschleusung in Tabellenprogrammen.

## Version 1.1.1 – 14.12.2026
- **Notenskala mit Tendenzen** von 1 bis 6: 1, 1−, 2+, 2, 2−, … 5−, 6 (keine 1+ und keine 6+/6−).

## Version 1.1.0 – 14.12.2026
- **Sitzplan:** Schüler nach Sitzposition anordnen, Plätze tauschen, alphabetisch verteilen, Tafel oben oder unten.
- **Tagesauswahl:** Bewertungen, Meldungen und Anwesenheit nachträglich für einen anderen Tag erfassen. Mit Unterrichtstagen springt ‹ / › zum vorherigen/nächsten Unterrichtstag.
- **Kalender** mit den Kursen je Tag (geplant und erfasst).
- **Meldungszähler** mit + und −, Auswertung als Summe und Ø je Stunde.
- Unterrichtstage pro Kurs einstellbar, Markierung „heute“ in der Kursliste.

## Version 1.0.0 – 14.12.2026
- Erste Version: verschlüsselte Speicherung (AES-256-GCM, Passwort), Kurse mit eigener Notenskala (Symbole, Noten 1–6, Punkte 0–15), frei definierbare Kategorien mit Gewichtung, Kachelansicht, Zufallsauswahl, Filter „unbewertet“, Anwesenheit, Halbjahre, CSV-Export, verschlüsseltes Backup, automatische Sperre, Schuljahresabschluss (Export und Löschen), Offline-Betrieb als installierbare Web-App.
