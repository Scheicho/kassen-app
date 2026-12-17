# Synchronisierung für Meine Kassen

## Voraussetzungen
- Ein Supabase-Projekt (kostenloser Tarif genügt für private Nutzung in kleiner Runde).
- Projekt-URL und öffentlicher `anon`/`publishable`-Schlüssel aus den API-Einstellungen.

## Einrichten
1. Im Supabase-Dashboard den SQL Editor öffnen und `supabase-setup.sql` ausführen.
2. In `config.js` `supabaseUrl` und `supabaseAnonKey` mit den Werten des Projekts füllen.
3. Die aktualisierten Dateien im Repository `Scheicho/kassen-app` veröffentlichen.
4. Auf jedem Handy die Kassen-App öffnen, einmal mit E-Mail/Passwort ein Konto erstellen und auf weiteren Handys mit demselben Konto anmelden.

`config.js` wird öffentlich ausgeliefert. Dort darf nur der öffentliche anon/publishable Schlüssel stehen, niemals der `service_role`-Schlüssel. Der Zugriff auf Buchungen wird in der Datenbank über Row Level Security auf das angemeldete Konto begrenzt.

Vorhandene lokale Buchungen werden beim ersten Login nur nach einer ausdrücklichen Bestätigung in das Supabase-Konto übernommen.

