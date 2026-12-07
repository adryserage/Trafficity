/** A number with a decimal comma and every digit of `String(n)`, so reading it back gives the same number. */
export const decimalComma = (n: number) => String(n).replace('.', ',')
