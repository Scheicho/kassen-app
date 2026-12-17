# Synchronisierung für Meine Kassen

## Einrichtung
Das Supabase-Projekt und die Datenbank sind bereits eingerichtet. Die veröffentlichte App enthält die Verbindungseinstellungen. Die App verwendet direkte Supabase-HTTP-Aufrufe und benötigt keine externe JavaScript-Bibliothek von einem CDN.

## Einrichten
1. Auf dem ersten Handy die aktuelle App öffnen und im Bereich „Synchronisierung“ ein Konto mit E-Mail und Passwort erstellen.
2. E-Mail-Bestätigung durchführen, falls Supabase danach fragt, und anschließend anmelden.
3. Auf weiteren Handys dieselbe App öffnen und mit demselben Konto anmelden.

`config-live.js` wird öffentlich ausgeliefert. Dort darf nur der öffentliche anon/publishable Schlüssel stehen, niemals der `service_role`-Schlüssel. Der Zugriff auf Buchungen wird in der Datenbank über Row Level Security auf das angemeldete Konto begrenzt. Die App fragt neue Änderungen automatisch alle drei Sekunden ab.

Vorhandene lokale Buchungen werden beim ersten Login nur nach einer ausdrücklichen Bestätigung in das Supabase-Konto übernommen.

