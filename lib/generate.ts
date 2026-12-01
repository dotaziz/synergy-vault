import { PASSWORD_CHARSETS } from './policy'

// Browser-side generation for the "Generate" button, so people see and can copy the value
// before saving it. Same character sets as the server.

/** Uniform random integer below `max`, by rejection sampling. */
function randomBelow(max: number) {
  const limit = Math.floor(0x100000000 / max) * max
  const buffer = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(buffer)
    if (buffer[0] < limit) return buffer[0] % max
  }
}

export function generatePassword(length = 32, symbols = true) {
  const { lower, upper, digits, symbols: marks } = PASSWORD_CHARSETS
  const classes = [lower, upper, digits, ...(symbols ? [marks] : [])]
  const all = classes.join('')
  const characters = classes.map(set => set[randomBelow(set.length)])
  while (characters.length < length) characters.push(all[randomBelow(all.length)])
  for (let index = characters.length - 1; index > 0; index--) {
    const swap = randomBelow(index + 1)
    ;[characters[index], characters[swap]] = [characters[swap], characters[index]]
  }
  return characters.join('')
}

/** Random key material, base64url encoded. */
export function generateKey(bytes = 32) {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)
  return btoa(String.fromCharCode(...buffer)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function generateFor(type: string) {
  return type === 'signing_key' || type === 'encryption_key' ? generateKey(32) : generatePassword(32, true)
}
