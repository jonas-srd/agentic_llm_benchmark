# Clinical Reasoning Study

Studienplattform für Ärzte über Prolific. **Next.js + React im Frontend, TypeScript/Hono als API, separater TypeScript-Agenten-Worker, gemeinsame Zod-Schemas.** Railway nutzt PostgreSQL; lokal funktioniert SQLite. Python ist für den aktuellen Betrieb nicht mehr erforderlich.

Die Struktur orientiert sich am geprüften Repository [Experiment-Next](https://github.com/morit1998/Experiment-Next/tree/3597760cf89662953c81847c170ca6eb6da3aa1c): Workspaces, dynamische Studienphasen, Fortschrittskopf, grüne Stage-Karten, geschützte Sitzungen, Entwurfsspeicherung und Ereignisprotokoll. Einzelheiten und bewusste Abweichungen stehen in [docs/architecture.md](docs/architecture.md).

```text
apps/web/           Next.js App Router, Studienphasen, Cookie und API-Vermittlung
apps/backend/src/   Hono-Routen, Studienlogik, Datenbank, OpenRouter und Worker
packages/shared/    Gemeinsame Schemas, Typen und Phasen-Navigation
scripts/            Lokaler Start und Studienverwaltung
examples/           Importformat und synthetische Pilotkonfigurationen
legacy/python/      Archiv der früheren Python-Anwendung, nicht im Deployment
```

## Studienablauf

1. Information und Einwilligung mit Prolific-Parametern.
2. Kurze Anleitung; Angaben zum ärztlichen Hintergrund folgen nach den Patient Cases.
3. Fünf zufällige Fälle aus allen drei Datensätzen, verteilt als 2/2/1 mit wechselndem Schwerpunkt. Jeder Fall wird nur einem Arzt zugeteilt, auch über Studienversionen hinweg.
4. Pro Fall **genau drei Runden mit dem Patienten**. GPT-6.1 Sol erhält Anamnese, Symptome und sämtliche objektiven Fallbefunde; auch Werte und Bilder werden im selben Arzt-Patienten-Gespräch erfragt. Es gibt keine Zuordnung zu einem Labor-Agenten. Eine Nachricht zählt als eine Runde. Enter sendet, Shift+Enter erzeugt einen Zeilenumbruch. Lesen und Entwurfsspeicherung lösen keinen Aufruf aus. Fehler zählen nicht als abgeschlossene Runde.
5. Erst nach drei erfolgreichen Antworten wird **genau eine Diagnose mit Confidence von 1–7** freigeschaltet. Der Slider beginnt bei 4. Es gibt keine Summenbedingung. Diagnose und Confidence sind erforderlich; zusätzliche Positionen werden abgelehnt. Servervalidierung gilt auch für direkte API-Aufrufe; Diagnoseentwürfe sind vor Frage drei gesperrt.
6. Pflichtbefragung zu Altersgruppe, klinischem Hintergrund, KI-Erfahrung, Fallvertrautheit, Schwierigkeit, Bedienbarkeit und externen Hilfsmitteln; optionales Freitextfeedback. Danach Debriefing, Wahl über Analyse-Einschluss und Rückkehr zu Prolific. Auch Ausschluss ermöglicht den regulären Abschluss. Details: [Confidence und Abschlussbefragung](docs/confidence-and-survey.md).

**Der Gesamtpool umfasst 300 Patientenfälle**. `cases_per_participant` bestimmt die Teilmenge, standardmäßig fünf. Lokal ist der feste Pool `clinical-300-0d303432` importiert: **100 MedQA, 100 NEJM, 100 MediQ**, einschließlich 100 NEJM-Originalbildern. Datenquelle ist [MedClarify](https://github.com/AI-in-Management/multiagent-medical-diagnosis-system/tree/b30b35ce56bd0fae3f0d3818e7064025a497532a). Auswahl und Datenaufteilung stehen unter [Falldaten](docs/case-pool.md). Ein separater Judge bewertet abgegebene Diagnosen automatisch im Hintergrund. Die Bewertung und Referenzlösung sind nur im Forschungsexport sichtbar.

Patient und Judge verwenden immer **GPT-6.1 Sol** (`openai/gpt-6.1-sol`). Auch der autonome Vergleich verwendet denselben Patienten-Prompt ohne Labor-Agenten. Die folgenden Modelle bleiben für den autonomen Doctor-Agenten verfügbar:

| Modell | OpenRouter-ID |
| --- | --- |
| GPT-6.1 Sol | `openai/gpt-6.1-sol` |
| Claude Sonnet 5.5 | `anthropic/claude-sonnet-5.5` |
| Qwen3.8 27B (Vision) | `qwen/qwen3.8-27b` |

Der Workflow `clinician` verwendet im Interview den menschlichen Arzt und einen Patienten-Agenten. `agent` betreibt zusätzlich den autonomen Doctor-Agenten für Vergleichsläufe. Modell und Referenzdiagnose bleiben Teilnehmenden verborgen. Fälle werden bereits beim Sitzungsstart in einer Datenbanktransaktion exklusiv reserviert und bei Abbruch nicht automatisch freigegeben. Bei 300 Fällen und fünf Fällen pro Arzt sind maximal 60 vollständige Teilnahmen möglich. Medizinische Testsitzungen reservieren Fälle in einem separaten Demobereich; sie verbrauchen keine Fälle der Hauptstudie.

Seitenzeiten werden ab Einwilligung alle zehn Sekunden sowie bei Sichtbarkeitswechsel und Verlassen gespeichert. Die Willkommensseite wird zunächst nur lokal gemessen und mit der Einwilligung übertragen. Der Export enthält gesamte Aufenthaltszeit, sichtbare Bearbeitungszeit, Vorbereitung pro Runde, Antwortwartezeit und Diagnosezeit. Die LLM-Laufzeiten werden zusätzlich serverseitig erfasst. Bei abruptem Schließen oder dauerhaftem Verbindungsverlust kann der letzte nicht übermittelte Zeitabschnitt fehlen; parallele Tabs erscheinen als getrennte Besuche. Die mobile Ansicht bietet 44-Pixel-Touchflächen, 16-Pixel-Eingaben, einen einspaltigen Fallablauf und einen kontinuierlich animierten Ladekreis für LLM-Antworten ohne sichtbare Warteuhr.

## Lokal starten

### Zusätzliche Doctor-Variante für den Offline-Benchmark

Der Benchmark akzeptiert `--doctor=icd` für den ICD-11-Doctor und `--doctor=baseline` für den bestehenden V10-Doctor (Standard). Beide verwenden denselben Fallexport, Patienten-Agenten, Judge und drei Fragerunden. Der ICD-Doctor darf offen oder geschlossen fragen. Der Prompt verlangt maximal 10 Wörter je Frage. Ab Wort 16 kürzt der Benchmark den Text vor der Übergabe an den Patienten. Jede Variante schreibt in eine eigene Ergebnisdatenbank. `prepare` richtet die Läufe ein, `pilot` führt einen Interviewlauf pro ausgewähltem Modell aus, `run` bearbeitet die restlichen Läufe.

Einmalig den englischen WHO-Katalog für ICD-11 MMS 2026-01 vorbereiten. Das Skript lädt das festgelegte Archiv und prüft seine SHA-256-Prüfsumme. Ein bereits heruntergeladenes WHO-ZIP kann als Argument übergeben werden. Alle Befehle laufen vom Projektstamm aus.

```powershell
python scripts/prepare-icd11.py
node --env-file=.env --import tsx scripts/doctor-benchmark.mjs INPUT.sqlite ICD.sqlite prepare all --doctor=icd
node --env-file=.env --import tsx scripts/doctor-benchmark.mjs INPUT.sqlite ICD.sqlite pilot all --doctor=icd
```

In `llm_icd_snapshots` bezeichnet `after_answer=0` die Ausgangsliste, 1–3 die Aktualisierung nach der jeweiligen Patientenantwort. Der Lookup bevorzugt einen eindeutigen exakten WHO-Titel und prüft sonst den angegebenen Code. Er speichert WHO-Titel und Kapitel. Kandidaten ohne Treffer bleiben mit leerem Kapitel erhalten. Die semantische Übereinstimmung eines gültigen Codes mit der frei formulierten Diagnose und die klinische Begründung eines Ausschlusses können anhand dieser Angaben und der aufgezeichneten Befunde geprüft werden.

`llm_icd_round_results` zählt Kandidaten, zugeordnete und geschlossene Kapitel je Runde. Die Felder `reference_listed_by_name` und `reference_retained_by_name` vergleichen Kandidatennamen mit der Referenzdiagnose und den hinterlegten Alternativen nach Entfernung äußerer Leerzeichen und ohne Beachtung der Großschreibung. Weitere Synonyme erfordern eine inhaltliche Zuordnung. Der bestehende Judge bewertet die finale Einzeldiagnose. Das Audit rekonstruiert aus den gespeicherten Modellantworten auch die vier ICD-Zustände.

Für ICD-Formatfehler zeigt `node --import tsx scripts/inspect-icd-format.mjs ICD.sqlite` pro betroffener Antwort, ob sie mit dem gespeicherten Gesprächsstand weiterverarbeitet werden kann. Der Modus `repair-format` verwendet dieselben Argumente wie `run` und setzt ausschließlich solche Interviews fort. Die ursprüngliche Rohantwort bleibt in `llm_calls`, der erste Fehler mit Rundennummer (Aufrufsequenz) in `llm_icd_format_recoveries`. Der Parser ignoriert ergänzende Kapitelangaben, übernimmt eine eindeutige JSON-Hülle namens `payload` und akzeptiert äußerlich zitierte wörtliche Belege. Fehlende Fragen und unbelegte Statusänderungen bleiben Fehler.

### Lokale Entwicklungsumgebung

Voraussetzung: Node.js 24 oder neuer.

```powershell
npm ci
Copy-Item .env.example .env
```

In `.env` getrennte zufällige Werte mit mindestens 32 Zeichen für `ADMIN_API_KEY` und `SESSION_SECRET` eintragen. Einen Wert erzeugen:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

`OPENROUTER_API_KEY` nur als Server-Secret hinterlegen. Ohne ihn funktioniert die Oberfläche, aber die erforderlichen Patientenantworten können nicht erzeugt werden. Niemals `NEXT_PUBLIC_` für Secrets verwenden. `.env`, lokale Datenbanken, Exporte unter `data/` und Logs sind von Git ausgeschlossen.

```powershell
npm run dev
```

Dieser Befehl baut die gemeinsamen Typen, aktualisiert die Datenbank und startet Frontend, API und Worker. Frontend: **http://localhost:3000/**. API: **http://localhost:8000/**; deren Startseite leitet zum Frontend weiter. `/health/ready` prüft die Datenbank. Die frühere FastAPI-Seite `/docs` gehört zum archivierten Python-Backend.

Die lokale Startseite bietet eine klar markierte Demo mit echten OpenRouter-Aufrufen. Demo-Endpunkte funktionieren nur in `APP_ENV=development` über eine direkte Loopback-Verbindung. `debug=1` umgeht keine Studienregeln. Lokal verwendet die Anwendung die vorhandene `benchmark.db`; die additive Migration erhält bestehende Tabellen und Daten.

Einzeln starten: `npm run migrate`, `npm run dev:backend`, `npm run dev:worker`, `npm run dev:web`. Gemeinsame Typen zuvor mit `npm run build --workspace @clinical/shared` bauen.

Für PostgreSQL kann alternativ `docker compose up --build` verwendet werden. Docker stellt bewusst keine öffentliche Demo bereit; eine reguläre Teststudie importieren. Die lokale Compose-Webseite verwendet ein HTTP-Cookie für localhost, Railway dagegen ein Secure-Cookie über HTTPS.

## Fallpool und Studienverwaltung

`examples/study.clinician.preview.json` zeigt das Format. Pro Fall: `id`, neutraler `title`, `opening`, `patient_facts`, `labs` (Testname → Originalbefund), `reference_diagnosis`, `source`, `source_id` und optional `media`. Ein Bild verweist mit `asset_id` auf seinen SHA-256-Hash, mit `test` auf eine Befundgruppe und besitzt eine neutrale `caption`. `examples/case.schema.json` beschreibt ein Fallobjekt. Originalbilder werden in der Datenbank gespeichert und erst nach einer erfolgreichen Patientenfrage zu den entsprechenden Bildern an die eigene Sitzung ausgeliefert.

Der lokale Pool liegt in `data/clinical-300/study.json`, sein Auswahlprotokoll in `manifest.json`, die Bilder in `media/`. Diese Dateien sind nicht in Git. `PREVIEW_STUDY_FILE=data/clinical-300/study.json` lädt sie in der lokalen Vorschau; ohne diese Variable stehen weiterhin drei synthetische Übungsfälle zur Verfügung. Bestehende Sitzungen behalten ihren bisherigen Fallsnapshot; „Restart preview“ startet die neue Vorschau.

Für eine neue Studienversion das `cases`-Array ersetzen, `cases_per_participant` festlegen und vor dem `final_check` die gewünschten Fragebögen bzw. Informationsschritte konfigurieren. Diagnoseschritte erzeugt der Server. Das Präfix `clinical-` ist reserviert. Eine neue `id`/`version`, finale Einwilligung, `is_demo: false`, echte `prolific_study_id` und `completion_code` setzen.

```powershell
node --env-file=.env scripts/study.mjs import examples/study.clinician.preview.json
# Nach Freigabe der tatsächlichen Studienmaterialien:
node --env-file=.env scripts/study.mjs activate meine-studien-id
node --env-file=.env scripts/study.mjs pause meine-studien-id
node --env-file=.env scripts/study.mjs export meine-studien-id data/export.json
```

Der Import aktiviert keine Studie. Demo-Konfigurationen können nicht aktiviert werden. Der Export überschreibt keine bestehenden Dateien. Importe sind auf 300 Fälle und 8,5 MB pro Admin-Anfrage begrenzt. Das Importwerkzeug lädt benötigte Bilder aus dem benachbarten `media`-Ordner vor der Studienkonfiguration hoch; einzelne Bilder dürfen bis zu 6 MB groß sein.

Teilnehmerlink:

```text
https://<web-domain>/study/intro?study=<studien-id>&PROLIFIC_PID=...&STUDY_ID=...&SESSION_ID=...
```

Die drei Prolific-IDs werden gespeichert; `STUDY_ID` muss zur Konfiguration passen. Dies ist keine Prolific-API-Identitätsprüfung. Rekrutierung, Bezahlung und Freigabe von Submissions bleiben in Prolific. Der Abschlusslink wird erst nach dem gespeicherten finalen Schritt ausgegeben.

## Sitzungen, Entwürfe und Agenten

- Der Browser erhält ein HttpOnly-/SameSite-Cookie für 72 Stunden; in Produktion zusätzlich Secure. Zugriffstoken gelangen nicht in Client-Props oder Browser-Storage. Hono speichert nur ihren HMAC-Hash. Der Browser spricht ausschließlich die eigene Next.js-Origin an; deren Vermittlung prüft POST-Origins und erlaubte Routen.
- Fallentwürfe werden nach 600 ms auf dem Server gespeichert. Separate Entwurfsrevisionen verhindern das Überschreiben durch einen veralteten Tab. Ein Neuladen oder erneutes Öffnen desselben Browsers stellt die Sitzung während der Cookie-Laufzeit wieder her. Nach Cookie-Verlust ist noch eine Wiederherstellung durch die Studienleitung zu ergänzen.
- Alte Python-Sitzungsdaten bleiben erhalten. Frühere Tokens in `sessionStorage` werden wegen des geänderten Frontend-Ports nicht automatisch in das neue Cookie übernommen. Die synthetische Vorschau `clinician-demo-v2` und die medizinische Vorschau `preview-clinical-300-0d303432` sind getrennte Studienversionen.
- Reihenfolge, Revisionen, Runden und endgültige Diagnose werden serverseitig geprüft. Identische Wiederholungen einer Submission mit derselben `request_id` erzeugen keine zweite Antwort.
- Persistente Aufträge haben eine 180-Sekunden-Lease. Unterbrochene Modellaufrufe werden nicht automatisch wiederholt. Fehlgeschlagene Patientenaufrufe geben ihre Runde genau einmal zurück; höchstens sechs Versuche je Fall innerhalb von zehn Minuten begrenzen Wiederholungen. Danach ist ein erneuter Versuch möglich, ohne die Drei-Runden-Regel zu umgehen.
- Der autonome Doctor stellt drei Fragen und erhält wie die Ärzte die Eingangsvignette, Patientenantworten und auf Nachfrage freigegebene Originalbilder. Nach der dritten Antwort gibt er eine Diagnose mit ganzzahliger `confidence` von 1 bis 7 ab. Patient und Judge verwenden versionierte Prompts; Details zu Faktenpaketen, unbekannten Angaben und Bewertung stehen unter [Prompts und Judge](docs/prompts-and-judge.md). Referenzdiagnose und akzeptierte Alternativen gehen ausschließlich an den Judge, nie an Patient oder Doctor.
- Provider-Fallback ist deaktiviert. Zurückgemeldetes Modell und vollständiger Antwortabschluss werden geprüft. Gespeichert werden Promptversion, Modell, Anbieter, Generation-ID, Nutzungsdaten und Laufzeit. Prompts können perfekte Faktentreue nicht garantieren.
- Gespeicherte Ereignisse umfassen Einwilligung, Abgaben, Fallbetreten/-verlassen und Sichtbarkeit der Seite. Kein Fingerprinting und keine Erfassung von Tastatureingaben außerhalb der ausdrücklich gespeicherten Fallentwürfe.

## API

| Route | Zweck |
| --- | --- |
| `GET /health/live`, `GET /health/ready` | Prozess und Datenbank |
| `POST /v1/admin/studies` | Inaktive Version importieren; `X-Admin-Key` |
| `POST /v1/admin/media` | Originalbild mit SHA-256-Prüfung importieren; Admin |
| `POST /v1/admin/studies/:id/activate` bzw. `/pause` | Einschreibung steuern; Admin |
| `GET /v1/studies/:id` | Studieninformation; inaktive Versionen nur für Admin |
| `POST /v1/studies/:id/sessions` | Einwilligung und Prolific-Einschreibung |
| `GET /v1/sessions/:id` | Aktueller Stand; Bearer-Sitzungstoken |
| `POST /v1/sessions/:id/steps/:step` | Fragebogen/Informationsschritt/finaler Check |
| `GET /v1/sessions/:id/cases/:step` | Aktueller Fall und Entwurf |
| `GET /v1/sessions/:id/cases/:step/media/:hash` | Bild nach erfolgreicher Anforderung; eigene Sitzung |
| `POST /v1/sessions/:id/cases/:step/questions` | Eine freie Frage an den Patienten |
| `POST /v1/sessions/:id/cases/:step/diagnosis` | Unveränderliche Diagnose |
| `POST /v1/sessions/:id/cases/:step/draft` | Entwurf mit eigener Revision |
| `POST /v1/sessions/:id/events` | Begrenzte, deduplizierte Ereignisse |
| `POST /v1/sessions/:id/runs`, `GET .../runs/:run` | Autonomer Agentenvergleich |
| `GET /v1/admin/studies/:id/export?limit=50&offset=0` | Forschungsexport einschließlich Modell, Referenz und Ereignissen |
| `GET /v1/admin/models` | Feste Modellliste; Admin |

## Railway

Vier Dienste in einem Projekt: **web + api + worker + PostgreSQL**. Repository-Root für alle Builds beibehalten. Die Konfiguration liegt in `.railway/railway.ts`; die veralteten `railway*.json`-Dateien wurden entfernt. Railway nimmt neue Dienste nicht mehr in Config as Code auf ([Migration](https://docs.railway.com/infrastructure-as-code)).

| Dienst | Konfigurationsdatei | Variablen |
| --- | --- | --- |
| web | `.railway/railway.ts`, Dienst `web` | `APP_ENV=production`, `BACKEND_URL=http://<api-private-domain>:8000`, `PUBLIC_FRONTEND_URL=https://<web-domain>`, `PORT=3000` |
| api | `.railway/railway.ts`, Dienst `api` | `APP_ENV=production`, `PORT=8000`, `HOST=::`, `DATABASE_URL`, `ADMIN_API_KEY`, `SESSION_SECRET`, `OPENROUTER_API_KEY`, `FRONTEND_URL=https://<web-domain>` |
| worker | `.railway/railway.ts`, Dienst `worker` | dieselben Datenbank- und Secret-Werte wie API; kein öffentlicher Port |

`DATABASE_URL` auf die private PostgreSQL-Variable referenzieren. Nur das Web braucht eine öffentliche Domain; administrative API-Aufrufe können über einen gesicherten lokalen Tunnel oder die Railway-Shell erfolgen. Keine Secrets in Buildargumente oder Frontend-Variablen setzen. Die API führt vor dem Start die additive Node-Migration aus; der Worker wartet bei fehlender Migration. Dienste in derselben Region starten und Datenbank-Backups aktivieren. `HOST=::` unterstützt auch IPv6 im [privaten Railway-Netz](https://docs.railway.com/networking/private-networking).

**Stand 11.11.2026:** Das private [Railway-Projekt clinical-reasoning-study](https://railway.com/project/1f9973c7-d6af-4a11-9293-208d0830e266?environmentId=a9f669fa-ba93-47f4-b0ea-6adc80a8fbb7) betreibt alle vier Dienste in `production`, Region `sfo`. Die [Webseite](https://web-production-9fa3b.up.railway.app) ist öffentlich; API, Worker und PostgreSQL besitzen keine öffentlichen Endpunkte. Der echte Pool `clinical-300-0d303432` mit 300 Fällen und 100 Originalbildern ist importiert und **inaktiv**, mit null eingeschriebenen Teilnehmenden. Über „Start test session“ lässt sich derselbe Ablauf ohne Prolific ausprobieren: fünf exklusiv zugeteilte Fälle aus allen drei Datensätzen (2/2/1), genau drei erfolgreiche Fragerunden vor jeder Diagnose, GPT-6.1 Sol für Patient und Judge sowie getrennte Testsitzungen mit erzwungenem Ausschluss von der Studienauswertung. `PUBLIC_DEMO_STUDY_ID` wählt den Pool; `PUBLIC_DEMO_MAX_SESSIONS=100` und die verbleibenden Fälle begrenzen die Anzahl der Testsitzungen. Die lokale Vorschau bleibt lokal.

Der echte Ablauf wurde über das veröffentlichte Next.js-Frontend und den Railway-Worker mit allen drei OpenRouter-Modellen geprüft: je drei Fragen, gesperrte vierte Frage, ursprüngliches NEJM-Bild inklusive SHA-256-Prüfung, frühe Diagnose bei null Fragen und Abschluss ohne Analyse-Einschluss. Dafür existieren separate inaktive QA-Studien; der eigentliche Studienpool wurde nicht aktiviert. Die Nachweise liegen lokal unter `data/railway-smoke-results.json` und `data/railway-deployment-audit.json`. Details zum Betrieb stehen unter [Deployment](docs/deployment.md).

Für Änderungen zuerst `railway config plan` prüfen und dann `railway config apply --yes` anwenden. Danach betroffene Dienste mit `railway up --service <name>` aus dem Repository-Root hochladen. Keine GitHub-Quellverknüpfung: Ein Git-Push allein löst derzeit kein Deployment aus. `preserve()` erhält die in Railway hinterlegten API-Secrets; Worker-Variablen referenzieren diese. Die native `railway.exe` muss unter Windows im `PATH` liegen, damit die Versionsprüfung des IaC-SDK funktioniert.

Automatische Volume-Backups sind **nicht aktiviert**: Railway hat die Einrichtung täglicher/wöchentlicher Backups mit dem Hinweis abgelehnt, dass dafür ein Pro-Workspace benötigt wird. Es wurde kein Tarifwechsel vorgenommen.

## Prüfen

```powershell
npm test
npm run typecheck
npm run build
npm run test:web
```

Tests verwenden simulierte Providerantworten ohne LLM-Kosten. Mit `TEST_DATABASE_URL` läuft dieselbe Backend-Suite zusätzlich gegen PostgreSQL in eigenen temporären Testschemata. GitHub Actions enthält diese Prüfung und beide Docker-Builds. Lokal wurden SQLite-Tests und der Next.js-/Hono-Build ausgeführt; Docker/PostgreSQL stehen auf diesem Rechner derzeit nicht zur Verfügung.

Vor einer echten Rekrutierung fehlen noch die fachliche Freigabe der importierten Fallaufteilung, finale Studien-/Einwilligungstexte, reale Prolific-Konfiguration und eine Backup-Lösung. Mehrtägige Follow-ups, blockweise Balancierung, Admin-Weboberfläche, Cookie-Wiederherstellung und Datenlöschungsabläufe sind nicht Bestandteil dieses Umbaus.
