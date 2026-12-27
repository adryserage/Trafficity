import { activeSector, useStore } from '../state/store'
import { nextAction } from './nextAction'

/** The action the panel puts forward for the project as it is now. */
export const useNextAction = () => useStore((s) => nextAction(s.pickedTile, activeSector(s)))
