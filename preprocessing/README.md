# Fallaufbereitung

Die ausführbare Aufbereitung liegt vollständig in diesem Repository: DeepSeek-Strukturierung, Korrektur leerer Symptomfelder, ID-Vergabe, JSON-Prüfung sowie die schon vorhandene Auswahl und Aufteilung für den Studienpool. Für den Python-Einstiegspunkt ist kein Import aus dem fremden Repository nötig. Voraussetzung: **Python 3.10 oder neuer, keine zusätzlichen Python-Pakete**.

## Herkunft und historische Studienfälle

Die ursprüngliche Implementierung stammt aus [MedClarify, Commit b30b35ce](https://github.com/AI-in-Management/multiagent-medical-diagnosis-system/tree/b30b35ce56bd0fae3f0d3818e7064025a497532a). Enthalten sind:

- `upstream/Data_Processing.ipynb`: ursprünglicher Zellcode, ohne gespeicherte Ausgaben, Ausführungszähler und Notebook-Metadaten.
- `upstream/NEJM_scraper.py`: unveränderter historischer Scraper als Quellnachweis; kein Bestandteil des neuen CLI-Laufs.
- `upstream/LICENSE` und `upstream/provenance.json`: MIT-Lizenz, Quellcommit und SHA-256 der Originaldateien.
- `prompts/structure.txt` und `prompts/repair.txt`: unveränderte aktive Prompts aus dem Notebook.
- `prepare.py`: eigenständig ausführbare Portierung einschließlich des DeepInfra-Requests aus `utils.py`.

Der verwendete Studienpool importiert bereits strukturierte **NEJM- und MediQ-Fälle** aus dieser Quelle. **MedQA wird im Studienadapter anhand geprüfter Faktenindizes aufgeteilt**, ohne neuen DeepSeek-Aufruf. Die Aufnahme dieses Codes belegt keinen nachträglichen eigenen DeepSeek-Lauf und ändert weder historische Fälle noch Studienergebnisse. Der Satz „we converted each case … using DeepSeek-R1-0528“ beschreibt unseren tatsächlichen Import daher nicht präzise.

## 1. Eingabedaten

Rohdaten, Bilder und generierte Dateien bleiben im ignorierten `data/`-Verzeichnis. Sie werden nicht zusammen mit dem Code veröffentlicht. Aus dem genannten Quellcommit werden `diagnosis_experiment/dataset/{nejm,mediq,medqa}.jsonl` benötigt. Jede Zeile muss eine eindeutige `id` und eine nichtleere Liste von Texten in `facts` enthalten. Antworten, Antwortoptionen, Erklärungen und Bild-Metadaten bleiben im Ergebnis erhalten, werden aber **nicht an das Strukturierungsmodell gesendet**. Die Fakten selbst müssen vorab fachlich geprüft sein.

Fehlen IDs vollständig, kann einmalig die ursprüngliche nullbasierte Zeilen-ID vergeben werden:

```powershell
python -m preprocessing.prepare index --input data/raw/without-ids.jsonl --output data/raw/with-ids.jsonl
```

Vorhandene IDs werden nicht neu vergeben. Die Zuordnung von Rohdaten und strukturierten Fällen erfolgt über IDs, nicht über die Reihenfolge.

## 2. Strukturieren

Vom Repository-Hauptverzeichnis aus, zunächst **ohne Netzwerkanfrage und ohne Ausgabedatei**:

```powershell
python -m preprocessing.prepare structure --dataset nejm --input data/sources/medclarify/diagnosis_experiment/dataset/nejm.jsonl --output data/preprocessing-rerun/structural_nejm.jsonl
```

Für MediQ und MedQA entsprechend `--dataset mediq` bzw. `--dataset medqa` und die zugehörigen Dateinamen verwenden. Die MedQA-Strukturierung ist verfügbar, wird für den historischen Studienpool aber nicht verwendet.

Ein echter Lauf erfordert die Umgebungsvariable `DEEPINFRA_API_KEY` und zusätzlich `--execute`. Der Schlüssel wird nicht in Dateien oder Logs geschrieben. Der Lauf verursacht API-Kosten:

```powershell
python -m preprocessing.prepare structure --dataset nejm --input data/sources/medclarify/diagnosis_experiment/dataset/nejm.jsonl --output data/preprocessing-rerun/structural_nejm.jsonl --execute
```

Verwendet werden `deepseek-ai/DeepSeek-R1-0528`, Temperatur `0.2`, `max_new_tokens=2500` und das originale Prompt-Template über die [native DeepInfra-API](https://docs.deepinfra.com/apis/deepinfra-native). Es gibt keinen stillen Modellwechsel. Die Verfügbarkeit des historischen Modells wird erst bei einem echten Lauf geprüft. Ungültiges Modell-JSON wird höchstens dreimal angefordert (`--attempts 1` deaktiviert Wiederholungen); Netzwerkfehler führen sofort zum Abbruch. Modell-Ausgaben werden ohne Reasoning-Text gespeichert.

## 3. Fehlende Symptome ergänzen

Dieser Schritt entspricht der zweiten Notebook-Runde. Die zu prüfenden **Fall-IDs** müssen explizit ausgewählt werden; die dort manuell verwendeten Zeilenpositionen sind keine allgemeine Auswahlregel.

```powershell
python -m preprocessing.prepare repair --dataset nejm --input data/preprocessing-rerun/structural_nejm.jsonl --original data/sources/medclarify/diagnosis_experiment/dataset/nejm.jsonl --ids 11 18 --output data/preprocessing-rerun/structural_nejm_repaired.jsonl
```

Die Beispiel-IDs sind keine fachliche Empfehlung. Erst nach Prüfung `--execute` ergänzen. Nur leere Haupt- oder Nebensymptomfelder werden übernommen; vorhandene Symptome und alle anderen Felder bleiben unverändert. Unausgewählte Fälle bleiben erhalten.

## 4. Prüfen und Studienpool erzeugen

```powershell
python -m preprocessing.prepare validate --input data/preprocessing-rerun/structural_nejm_repaired.jsonl
python -m unittest discover -s preprocessing/tests -v
```

Jeder schreibende Lauf legt `<output>.manifest.json` mit Status, Quell- und Codehashes sowie bei Modellläufen Modell, Parametern, Prompthash und Anzahl der Aufrufe an. Nur `status: complete` bezeichnet einen abgeschlossenen Lauf. Bei Fehlern bleibt eine entsprechend markierte Ausgabe zurück; für Wiederholungen einen neuen Zielpfad wählen. Bestehende Dateien werden nie überschrieben. Schema-Prüfung erkennt keine erfundenen oder verlorenen medizinischen Informationen; vor Studiennutzung ist ein inhaltlicher Vergleich mit den Quellen notwendig.

Der bestehende Studienpfad liegt in:

- `scripts/medical-pool.mjs`: Eignungsfilter, deterministische Auswahl, MedQA-Faktenindizes und Feldaufteilung.
- `scripts/prepare-medical-pool.mjs`: Import der Quelldateien, kontrollierter Bildabruf, Manifest und Studienkonfiguration.
- `apps/backend/src/domain/facts.ts`: deterministische Zerlegung der importierten Quelltexte in Fakten mit IDs.
- [docs/case-pool.md](../docs/case-pool.md): Wiederherstellung des eingefrorenen 300-Fall-Pools mit seinem ursprünglichen Seed.

Neue DeepSeek-Ausgaben werden **nicht automatisch in den bestehenden Pool eingebaut**. Die historische Reproduktion verwendet weiterhin den gepinnten Quellenstand und dessen strukturierte Dateien. Eine neue Generierung erfordert eine eigene fachliche Freigabe und ein neues Poolmanifest.

## Grenzen der Rekonstruktion

Das Originalnotebook enthält lokale Pfade, manuelle Korrekturpositionen und einen Import des umfangreichen fremden `utils.py`. Es dient hier als historische Referenz; der unterstützte Einstiegspunkt ist `python -m preprocessing.prepare`. Die Portierung erhält Prompts, Modell und Generierungsparameter, behebt aber ID-Zuordnung, Fehlerbehandlung und Metadaten-Trennung. Bei NEJM verwendet sie die bereits kuratierten `facts`, statt pauschal das letzte Element einer Liste zu entfernen. Bei Reparaturen sendet sie ausschließlich Bericht und Fakten statt kompletter Datensätze inklusive Lösung. Sie garantiert deshalb keine byte-identische Wiederholung historischer LLM-Ausgaben.

Der ursprüngliche Scraper benötigt separat `requests`, `beautifulsoup4`, `cloudscraper`, `fake-useragent` und `urllib3`; er wird hier weder installiert noch ausgeführt. Die Quelle liefert nicht für alle importierten Datensätze ein lückenlos ausführbares Skript von der ursprünglichen Veröffentlichung bis zu den kuratierten Fakten. Diese vorgelagerte Datenkuratierung wird nicht nachträglich als reproduziert ausgegeben. Die vorhandene JSON-Aufbereitung und unser gesamter anschließender Studienadapter sind dagegen im eigenen Repository enthalten.
