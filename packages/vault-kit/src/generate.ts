// Strong values made in the browser with Web Crypto, so people see a value before saving it.
// Look-alike characters (0/O, 1/l/I) are left out so values survive being read aloud.

const LOWER = 'abcdefghijkmnopqrstuvwxyz'
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIGITS = '23456789'
const SYMBOLS = '!#%+-=@^_~'

export interface GenerateOptions { length?: number; symbols?: boolean }

function randomBelow(max: number) {
  const limit = Math.floor(0x100000000 / max) * max
  const buffer = new Uint32Array(1)
  for (;;) {
    globalThis.crypto.getRandomValues(buffer)
    if (buffer[0] < limit) return buffer[0] % max
  }
}

/** A password with every character class present. Length 12 to 256, default 32. */
export function generatePassword({ length = 32, symbols = false }: GenerateOptions = {}) {
  if (!Number.isInteger(length) || length < 12 || length > 256) throw new Error('Passwords are 12 to 256 characters')
  const classes = [LOWER, UPPER, DIGITS, ...(symbols ? [SYMBOLS] : [])]
  const all = classes.join('')
  const characters = classes.map(set => set[randomBelow(set.length)])
  while (characters.length < length) characters.push(all[randomBelow(all.length)])
  for (let index = characters.length - 1; index > 0; index--) {
    const swap = randomBelow(index + 1)
    ;[characters[index], characters[swap]] = [characters[swap], characters[index]]
  }
  return characters.join('')
}
