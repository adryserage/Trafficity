import { useState, type InputHTMLAttributes } from 'react'
import { inLimits } from '../engine/paramLimits'
import { clamp } from './assumptions'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'onBlur' | 'min' | 'max'> & {
  value: number
  min: number
  max?: number
  onValue: (value: number) => void
}

/**
 * A number field that keeps what is being typed. Each value within the limits goes to `onValue` at once; one outside waits
 * for the end of the typing, then takes the nearest limit. Limits applied at each key would turn the `2` of `200` into the
 * minimum. A field left empty takes back its value.
 */
export function NumberInput({ value, min, max = Infinity, onValue, ...rest }: Props) {
  const [typed, setTyped] = useState<string | null>(null)
  return (
    <input
      type="number"
      {...rest}
      min={min}
      max={Number.isFinite(max) ? max : undefined}
      value={typed ?? value}
      onChange={(e) => {
        setTyped(e.target.value)
        if (inLimits(e.target.valueAsNumber, { min, max })) onValue(e.target.valueAsNumber)
      }}
      onBlur={(e) => {
        const last = e.target.valueAsNumber
        setTyped(null)
        if (Number.isFinite(last) && !inLimits(last, { min, max })) onValue(clamp(last, { min, max }))
      }}
    />
  )
}
