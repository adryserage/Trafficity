import { expect, it, vi } from 'vitest'
import { FileInput } from './FileInput'

const sources = import.meta.glob<string>('./*.tsx', { query: '?raw', import: 'default', eager: true })

it('gives the same file again when it is chosen twice, and nothing when the choice is cancelled', () => {
  const onFile = vi.fn()
  const { onChange } = FileInput({ ref: null, accept: '.csv', onFile }).props
  const file = new File(['a'], 'comptages.csv')
  // A browser sends no `change` event while the field still holds the same path.
  const target = { value: '', files: [] as File[] }
  const choose = (path: string) => {
    if (target.value === path) return
    Object.assign(target, { value: path, files: path ? [file] : [] })
    onChange({ target })
  }
  choose('comptages.csv')
  choose('comptages.csv')
  expect(onFile.mock.calls).toEqual([[file], [file]])
  onChange({ target: { value: '', files: [] } })
  expect(onFile).toHaveBeenCalledTimes(2)
})

it('is the only file field of the interface', () => {
  const holders = Object.entries(sources).filter(([path, text]) => !path.includes('.test.') && text.includes('type="file"'))
  expect(holders.map(([path]) => path)).toEqual(['./FileInput.tsx'])
})
