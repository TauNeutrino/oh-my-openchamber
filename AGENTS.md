# Repo 1: oh-my-openchamber (Pack-Quelle)

Dieses Repo ist die Quelle der Wahrheit für das oh-my-openchamber-Pack
(Conductor-Doctrine, 7 Personas, Protokolle, routes.md, chains.json, model-chains-Skill,
generate-agents.mjs). Der User installiert es nie direkt — die Verteilung läuft
ausschließlich über die Extension **TauNeutrino/oh-my-openchamber-extention**,
die dieses Repo beim Build als Wert bündelt und Updates pro Projekt einspielt.

## Architektur-Kontext

- **Dieses Repo (1):** Inhalt — Doctrine/Skill/Generator/Harness. Änderungen hier steuern das Routing-Verhalten.
- **Extension-Repo (2): TauNeutrino/oh-my-openchamber-extention** — Verteil- und Verwaltungsapparat (Panel + Service). Enthält keine eigene Doctrine.
- Build-Kopplung: `omoc-extension/build.mjs` kopiert dieses Repo (env `PACK_REPO`, default `../openchamber-orchestration`) nach `service/pack/`.
- **Self-managed Agents:** generierte Agent-Dateien gehören dem User (Modelle/Prompts nur über die Extension-UI). `generate-agents.mjs` überschreibt nie bestehende Dateien; `--refresh` erneuert Doctrine-Abschnitte und das pack-owned Frontmatter (description, mode, permissions, doctrine-sha256, pack-version) und erhält Modell, eigene Frontmatter-Keys und `<!-- custom:begin -->`-Blöcke.

## Release-Prozess (bindend)

1. Änderung in diesem Repo machen (Doctrine/Skill/Generator/Harness).
2. `pack.json` → `version` erhöhen (SemVer; Bump mit jeder Doctrine-/Skill-Änderung).
3. Commit + Tag setzen: `git tag pack/vX.Y.Z && git push origin main pack/vX.Y.Z`.
4. Die GitHub-Action `.github/workflows/release.yml` erstellt automatisch das GitHub-Release und hängt `pack-manifest.json` an (Dateiliste + SHA256 für jede verteilte Datei). Tag und `pack.json`-Version müssen übereinstimmen, sonst schlägt die CI fehl.
5. Die CI des Extension-Repos (stündlicher Sync) nimmt das neueste Release, rebuildet die Bundles und setzt bei Änderung das Extension-Release. Die Extension-UI kann das Release zusätzlich direkt ziehen (Manifest → raw.githubusercontent.com am Release-Tag).

Regeln:
- Es gibt **keine** Manuell-Install-Aufrufe an User — Distribution nur über Releases dieser Pipeline.
- `pack.json`-Version niemals ohne Inhalt-Änderung bumpen; kein Release ohne Manifest.
- Der Harness (`evals/`) ist kein Teil des verteilten Pack-Set — er bleibt dev-only in diesem Repo.
