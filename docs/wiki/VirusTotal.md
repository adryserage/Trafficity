[Version française](fr-VirusTotal)

<!-- Compare the SHA-256 fingerprint of a Trafficity installer with the published one and open its antivirus report before you run it. -->

# VirusTotal

[VirusTotal](https://www.virustotal.com) runs a file through about 70 antivirus engines. The fingerprint of an installer is enough to open its report, which always shows the latest analysis.

The installers are not signed with a Windows or Apple certificate. Windows SmartScreen and macOS Gatekeeper warn about that, whatever the antivirus result (see [Getting started](Getting-started)).

## Check a file yourself

1. Download the file from the [releases page](https://github.com/adryserage/Trafficity/releases).
2. Compute its SHA-256 fingerprint:
   - Windows (PowerShell): `Get-FileHash .\Trafficity_0.1.0_x64-setup.exe`
   - macOS: `shasum -a 256 Trafficity_0.1.0_aarch64.dmg`
   - Linux: `sha256sum Trafficity_0.1.0_amd64.AppImage`
3. Compare it with the one in the release notes of your version, or with the table below for version 0.1.0. A different fingerprint means the file is not the one published here: do not run it.
4. Paste the fingerprint in the search box of VirusTotal to open the report. If VirusTotal does not know it, send the file there.

## Version 0.1.0

| File | System | SHA-256 | Report |
| --- | --- | --- | --- |
| `Trafficity_0.1.0_x64-setup.exe` | Windows | `c29e31603e37350a9f7f69afaa12d0d1dd4de73c6edf1577ccdbe73b37d790a1` | [VirusTotal](https://www.virustotal.com/gui/file/c29e31603e37350a9f7f69afaa12d0d1dd4de73c6edf1577ccdbe73b37d790a1) |
| `Trafficity_0.1.0_aarch64.dmg` | macOS | `4049f7489b8e76d3d7a606838542fb5c12299688d1112cc7b38c0e76ce2db1a9` | [VirusTotal](https://www.virustotal.com/gui/file/4049f7489b8e76d3d7a606838542fb5c12299688d1112cc7b38c0e76ce2db1a9) |
| `Trafficity_aarch64.app.tar.gz` | macOS (update) | `c1f632f7ea8babd256e0b791aadd938b8f142da1a2012adeeea1f30d6afbeb5c` | [VirusTotal](https://www.virustotal.com/gui/file/c1f632f7ea8babd256e0b791aadd938b8f142da1a2012adeeea1f30d6afbeb5c) |
| `Trafficity_0.1.0_amd64.AppImage` | Linux | `5d0b93fae244a76db695c49044f599dcfd3b208afe87e9f2345d9f823acb9a67` | [VirusTotal](https://www.virustotal.com/gui/file/5d0b93fae244a76db695c49044f599dcfd3b208afe87e9f2345d9f823acb9a67) |

## See also

- [Uninstall](Uninstall)
