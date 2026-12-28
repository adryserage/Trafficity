import type { Ref } from 'react'

/** The hidden file field a button opens. It is emptied after each choice, or choosing the same file again, once corrected, would do nothing. */
export function FileInput({ ref, accept, onFile }: { ref: Ref<HTMLInputElement>; accept: string; onFile: (file: File) => void }) {
  return (
    <input
      ref={ref}
      type="file"
      accept={accept}
      hidden
      onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) onFile(file)
      }}
    />
  )
}
