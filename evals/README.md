# Routing-Harness

Das Harness testet live, ob ein **Conductor** (oh-my-openchamber) Aufgaben richtig
routet: richtige Persona/Tier in der Route-Zeile, richtige Delegationen, korrekte
Abstinenz bei Trivialem, wohlgeformte ESCALATEs und ein DONE mit Artifact-Bezug.

Drei Teile (Contract: `SPEC.md`):

- `precheck.mjs` — offline Validatoren (chains.json, routes.md, Return-Contract,
  conductor.md). Keine Model-Calls, kein Netz.
- `run.mjs` — live Runner: erstellt pro Fall eine Conductor-Session über die
  `opencode`-CLI, wartet auf Idle, extrahiert das Transcript und bewertet die
  Assertions aus der Suite.
- `suites/*.json` — Testfälle (Schema in `SPEC.md`), von der Suite-Lane gepflegt.

## Kommandos

```bash
# Offline-Validierung (immer zuerst, keine Kosten)
node evals/precheck.mjs

# Live-Run (braucht installiertes Pack im Zielprojekt, kostet Tokens)
node evals/run.mjs --project /path/to/project

# Optional: Suite/Filter/Consistency/Judge
node evals/run.mjs --project /path/to/project --suite routing --cases route-artist-styling \
  --trials 3 --judge --judge-model opencode-go/glm-5.3-flash#low
```

## Exit-Codes

- `0` — alle Fälle bestanden
- `1` — mindestens ein Fall nicht bestanden (Assertions fehlgeschlagen)
- `2` — unvollständig: Timeout, Server-/Transportfehler, oder Usage-Fehler

## Hinweise

- Live-Runs setzen voraus, dass das Pack im Zielprojekt installiert ist
  (`install.mjs`) und kosten echte Tokens — jede Case-Session ist eine echte
  Conductor-Session.
- Der Judge (`--judge`) ist rein **advisory**: seine Noten landen im Report und in
  der Konsole, ändern aber nie `pass` oder den Exit-Code. Unparsebare Verdicte
  werden als `Unknown` vermerkt, ohne Retry.
- `results/` ist gitignored und wird nie committed: pro Fall Transcript + Checks,
  plus `report.json` mit Zusammenfassung (passRate, consistency^k, gewichtete
  Kategorie-Rates).
