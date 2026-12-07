[English version](VirusTotal)

# VirusTotal

Chaque installateur de Trafficity est soumis à [VirusTotal](https://www.virustotal.com), qui le passe dans environ 70 antivirus. Les liens ci-dessous ouvrent le rapport en direct de chaque fichier : le résultat affiché est toujours celui de la dernière analyse.

Les installateurs ne sont pas signés par un certificat Windows ou Apple. SmartScreen sur Windows et Gatekeeper sur macOS le signalent, quel que soit le résultat antivirus (voir [Prise en main](fr-Prise-en-main)).

## Vérifier un fichier vous-même

1. Téléchargez le fichier depuis la [page des versions](https://github.com/adryserage/Trafficity/releases).
2. Calculez son empreinte SHA-256 :
   - Windows (PowerShell) : `Get-FileHash .\Trafficity_0.1.0_x64-setup.exe`
   - macOS : `shasum -a 256 Trafficity_0.1.0_aarch64.dmg`
   - Linux : `sha256sum Trafficity_0.1.0_amd64.AppImage`
3. Comparez-la au tableau ci-dessous, puis ouvrez le rapport. Une empreinte différente veut dire que le fichier n'est pas celui publié ici : ne le lancez pas.

Les notes de chaque nouvelle version donnent les empreintes et les rapports de ses fichiers.

## Version 0.1.0

| Fichier | Système | SHA-256 | Rapport |
| --- | --- | --- | --- |
| `Trafficity_0.1.0_x64-setup.exe` | Windows | `c29e31603e37350a9f7f69afaa12d0d1dd4de73c6edf1577ccdbe73b37d790a1` | [VirusTotal](https://www.virustotal.com/gui/file/c29e31603e37350a9f7f69afaa12d0d1dd4de73c6edf1577ccdbe73b37d790a1) |
| `Trafficity_0.1.0_aarch64.dmg` | macOS | `4049f7489b8e76d3d7a606838542fb5c12299688d1112cc7b38c0e76ce2db1a9` | [VirusTotal](https://www.virustotal.com/gui/file/4049f7489b8e76d3d7a606838542fb5c12299688d1112cc7b38c0e76ce2db1a9) |
| `Trafficity_aarch64.app.tar.gz` | macOS (mise à jour) | `c1f632f7ea8babd256e0b791aadd938b8f142da1a2012adeeea1f30d6afbeb5c` | [VirusTotal](https://www.virustotal.com/gui/file/c1f632f7ea8babd256e0b791aadd938b8f142da1a2012adeeea1f30d6afbeb5c) |
| `Trafficity_0.1.0_amd64.AppImage` | Linux | `5d0b93fae244a76db695c49044f599dcfd3b208afe87e9f2345d9f823acb9a67` | [VirusTotal](https://www.virustotal.com/gui/file/5d0b93fae244a76db695c49044f599dcfd3b208afe87e9f2345d9f823acb9a67) |

## Voir aussi

- [Désinstaller](fr-Desinstaller)
