[Version française](fr-Groupes-de-secteurs)

# Sector groups

A group joins 2 to 4 imported sectors that touch each other and simulates them as one network. Use it when the traffic you study crosses the edge of a 1 km square: a corridor, a bridge, a road that ends in the next square.

## Form a group

1. Import each sector of the group first, with a normal click on its square (see [Getting started](Getting-started)).
2. Make one of them the active sector.
3. Hold Ctrl (Cmd on macOS) and click a neighbouring imported sector. Both become a group and the map draws them as one area.
4. Ctrl + click (Cmd + click) on more neighbours to grow the group, up to 4 squares. A square that touches none of the others is refused.

Ctrl + click on a square of the group takes it out. This only works when no drawing tool is in use.

## What changes with a group

- The group appears under "Groupes" (groups) in the side panel, with its sectors and the size of its network. Click it to make it the active study.
- One simulation runs for the whole group. Counts, scenario changes and calibration then apply to the group.
- The scenario changes you made in each sector are carried into the group, street by street. When a change has no match or conflicts with a change of another sector, a note under "Avis sur le groupe actif" (notes on the active group) names the sector and the street.
- A computation takes longer: 4 to 7 seconds for 4 squares, against less than a second for one.
- The group is saved in the `.trafficity` file. In the web demo, a group does not count in the limit of 10 sectors.

## Undo a group

Click "Défaire" (undo) next to the group. Its sectors stay, with their own scenarios. Removing one of its sectors also removes the group.

## See also

- [Scenarios and reports](Scenarios-and-reports): the changes you can make to a sector or a group.
- [The model](The-model): what is computed.
