[Version française](CHANGELOG.fr.md)

# Changelog

Changes that users of Trafficity can see, version by version. Downloads are on the [releases page](https://github.com/adryserage/Trafficity/releases).

## 0.1.1 (2026-12-07)

### New

- Sector groups: Ctrl + click (Cmd + click on macOS) joins 2 to 4 neighbouring imported sectors into one study, simulated as a single network. See [Sector groups](https://github.com/adryserage/Trafficity/wiki/Sector-groups) in the wiki.

### Fixed

- Choosing another sector while a computation runs now computes the sector you chose. Before, it stayed without results.
- A parking correction made on the second half of a split street is now saved.
- The hours timeline and the view buttons no longer hide the bottom of the framed sector.
- In the report, community counts from the second one onwards no longer spill into the label column.
- A counting site that appears twice with the same id (in a `.trafficity` file or a Quebec Ministry of Transportation count file) is kept once.
- Faster computation for sectors with parts of the network cut off from the main grid.

## 0.1.0 (2026-12-07)

First public version.

- Web demo and desktop application for Windows, macOS (Apple Silicon) and Linux. The installed application updates itself.
- Import of a 1 km sector from OpenStreetMap and simulation of a weekday, hour by hour, for cars, bicycles, buses and trucks.
- Scenarios (closures, directions, signals, bike lanes) compared with the current network, with a printable report.
- Comparison with the published counts of the City of Montréal and the Quebec Ministry of Transportation.
