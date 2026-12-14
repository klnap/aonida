export type DecimalRoundingMode = 'reject' | 'half-up' | 'half-even' | 'toward-zero'

export function normalizeDecimal(value: string, precision: number, scale: number, rounding: DecimalRoundingMode = 'reject'): string | undefined {
  if (value.length > 2002 || !Number.isInteger(precision) || precision < 1 || precision > 1000 || !Number.isInteger(scale) || scale < 0 || scale > precision) return
  const parsed = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value)
  if (!parsed) return
  const negative = parsed[1] === '-'
  const integer = parsed[2]!.replace(/^0+(?=\d)/, '')
  const sourceFraction = parsed[3] ?? ''
  let fraction = sourceFraction.slice(0, scale).padEnd(scale, '0')
  const discarded = sourceFraction.slice(scale)
  if (discarded && /[1-9]/.test(discarded)) {
    if (rounding === 'reject') return
    const first = discarded.charCodeAt(0) - 48
    const restNonZero = /[1-9]/.test(discarded.slice(1))
    const lastRetained = scale ? Number(fraction.at(-1)) : Number(integer.at(-1))
    const increment = rounding === 'half-up' ? first >= 5
      : rounding === 'half-even' ? first > 5 || first === 5 && (restNonZero || lastRetained % 2 === 1)
        : false
    if (increment) {
      const factor = 10n ** BigInt(scale)
      const magnitude = BigInt(integer) * factor + BigInt(fraction || '0') + 1n
      const digits = magnitude.toString().padStart(scale + 1, '0')
      const whole = (scale ? digits.slice(0, -scale) : digits).replace(/^0+(?=\d)/, '')
      fraction = scale ? digits.slice(-scale) : ''
      if (whole !== '0' && whole.length > precision - scale) return
      const sign = negative && magnitude !== 0n ? '-' : ''
      return `${sign}${whole}${scale ? `.${fraction}` : ''}`
    }
  }
  if (integer !== '0' && integer.length > precision - scale) return
  const zero = integer === '0' && !/[1-9]/.test(fraction)
  return `${negative && !zero ? '-' : ''}${integer}${scale ? `.${fraction}` : ''}`
}

export function normalizeBigInteger(value: string, precision = 1000): string | undefined {
  if (value.length > 1002 || !Number.isInteger(precision) || precision < 1 || precision > 1000 || !/^[+-]?\d+$/.test(value)) return
  const canonical = BigInt(value).toString()
  const digits = canonical.startsWith('-') ? canonical.length - 1 : canonical.length
  return digits <= precision ? canonical : undefined
}

export function compareDecimals(left: string, right: string): -1 | 0 | 1 | undefined {
  if (left.length > 2002 || right.length > 2002) return
  const a = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(left)
  const b = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(right)
  if (!a || !b) return
  const scale = Math.max(a[3]?.length ?? 0, b[3]?.length ?? 0)
  const toInteger = (match: RegExpExecArray) => {
    const fraction = (match[3] ?? '').padEnd(scale, '0')
    const magnitude = BigInt(match[2]! + fraction)
    return match[1] === '-' ? -magnitude : magnitude
  }
  const x = toInteger(a), y = toInteger(b)
  return x < y ? -1 : x > y ? 1 : 0
}

export function addDecimals(left: string, right: string, precision: number, scale: number, rounding: DecimalRoundingMode = 'reject'): string | undefined {
  if (left.length > 2002 || right.length > 2002 || !Number.isInteger(precision) || precision < 1 || precision > 1000 || !Number.isInteger(scale) || scale < 0 || scale > precision) return
  const parsedLeft = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(left)
  const parsedRight = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(right)
  if (!parsedLeft || !parsedRight || scale < 0 || scale > 1000) return
  const workScale = Math.max(scale, parsedLeft[3]?.length ?? 0, parsedRight[3]?.length ?? 0)
  const toInteger = (match: RegExpExecArray) => {
    const magnitude = BigInt(match[2]! + (match[3] ?? '').padEnd(workScale, '0'))
    return match[1] === '-' ? -magnitude : magnitude
  }
  const sum = toInteger(parsedLeft) + toInteger(parsedRight)
  const negative = sum < 0n
  const digits = (negative ? -sum : sum).toString().padStart(workScale + 1, '0')
  const value = `${negative ? '-' : ''}${workScale ? `${digits.slice(0, -workScale)}.${digits.slice(-workScale)}` : digits}`
  return normalizeDecimal(value, precision, scale, rounding)
}

export function multiplyDecimals(left: string, right: string, precision: number, scale: number, rounding: DecimalRoundingMode = 'reject'): string | undefined {
  const a = parseDecimal(left), b = parseDecimal(right)
  if (!a || !b || !validShape(precision, scale)) return
  const product = a.coefficient * b.coefficient
  return normalizeDecimal(formatScaled(product, a.scale + b.scale), precision, scale, rounding)
}

export function divideDecimals(left: string, right: string, precision: number, scale: number, rounding: DecimalRoundingMode = 'reject'): string | undefined {
  const a = parseDecimal(left), b = parseDecimal(right)
  if (!a || !b || b.coefficient === 0n || !validShape(precision, scale)) return
  let numerator = a.coefficient
  let denominator = b.coefficient
  const exponent = b.scale + scale - a.scale
  if (exponent >= 0) numerator *= 10n ** BigInt(exponent)
  else denominator *= 10n ** BigInt(-exponent)
  const negative = (numerator < 0n) !== (denominator < 0n)
  const dividend = numerator < 0n ? -numerator : numerator
  const divisor = denominator < 0n ? -denominator : denominator
  let quotient = dividend / divisor
  const remainder = dividend % divisor
  if (remainder !== 0n) {
    if (rounding === 'reject') return
    const twice = remainder * 2n
    const increment = rounding === 'half-up' ? twice >= divisor
      : rounding === 'half-even' ? twice > divisor || twice === divisor && quotient % 2n === 1n
        : false
    if (increment) quotient++
  }
  const signed = negative && quotient !== 0n ? -quotient : quotient
  return normalizeDecimal(formatScaled(signed, scale), precision, scale, 'reject')
}

function parseDecimal(value: string): { coefficient: bigint; scale: number } | undefined {
  if (value.length > 2002) return
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value)
  if (!match) return
  const fraction = match[3] ?? ''
  const magnitude = BigInt(`${match[2]}${fraction}`)
  return { coefficient: match[1] === '-' ? -magnitude : magnitude, scale: fraction.length }
}

function formatScaled(coefficient: bigint, scale: number): string {
  const negative = coefficient < 0n
  const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, '0')
  const value = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits
  return `${negative ? '-' : ''}${value}`
}

function validShape(precision: number, scale: number): boolean {
  return Number.isInteger(precision) && precision >= 1 && precision <= 1000 && Number.isInteger(scale) && scale >= 0 && scale <= precision
}
