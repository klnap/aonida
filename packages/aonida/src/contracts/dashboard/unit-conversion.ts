/** Decimal and rational definitions relative to a family base. No floating-point unit arithmetic. */
type Scale = string | readonly [numerator: string, denominator: string, offset?: string]
const catalog = {
  mass: { kg: '1', g: '0.001', mg: '0.000001', µg: '0.000000001', t: '1000', lb: '0.45359237', oz: '0.028349523125', ozt: '0.0311034768', ct: '0.0002' },
  length: { m: '1', mm: '0.001', cm: '0.01', km: '1000', in: '0.0254', ft: '0.3048', yd: '0.9144', mi: '1609.344', nmi: '1852' },
  area: { 'm²': '1', 'cm²': '0.0001', 'mm²': '0.000001', 'km²': '1000000', 'in²': '0.00064516', 'ft²': '0.09290304', ha: '10000', acre: '4046.8564224' },
  volume: { L: '1', mL: '0.001', 'm³': '1000', 'cm³': '0.001', 'gal-US': '3.785411784', 'gal-imp': '4.54609', 'fl-oz-US': '0.0295735295625', 'fl-oz-imp': '0.0284130625' },
  temperature: { '°C': '1', '°F': ['5', '9', '-32'], K: ['1', '1', '-273.15'] },
  speed: { 'm/s': '1', 'km/h': ['5', '18'], mph: '0.44704', kn: ['463', '900'] },
  pressure: { Pa: '1', hPa: '100', kPa: '1000', MPa: '1000000', bar: '100000', atm: '101325', psi: ['4.4482216152605', '0.00064516'] },
  energy: { J: '1', kJ: '1000', MJ: '1000000', Wh: '3600', kWh: '3600000', 'cal-th': '4.184' },
  power: { W: '1', mW: '0.001', kW: '1000', MW: '1000000', 'hp-mech': '745.69987158227022' },
  frequency: { Hz: '1', kHz: '1000', MHz: '1000000', GHz: '1000000000' },
  data: { bit: '1', B: '8', kB: '8000', MB: '8000000', GB: '8000000000', TB: '8000000000000', KiB: '8192', MiB: '8388608', GiB: '8589934592', TiB: '8796093022208' },
  angle: { '°': '1', turn: '360', rad: ['180', '3.1415926535897932384626433832795028841971693993751'] },
  density: { 'kg/m³': '1', 'g/cm³': '1000', 'g/L': '1', 'kg/L': '1000', 'lb/ft³': ['0.45359237', '0.028316846592'] },
  force: { N: '1', kN: '1000', lbf: '4.4482216152605', kgf: '9.80665' },
  current: { A: '1', mA: '0.001', µA: '0.000001', kA: '1000' },
  voltage: { V: '1', mV: '0.001', kV: '1000' },
  charge: { C: '1', Ah: '3600', mAh: '3.6' },
  torque: { 'N·m': '1', 'N·cm': '0.01', 'lbf·ft': '1.3558179483314004' },
  flow: { 'L/s': '1', 'L/min': ['1', '60'], 'm³/s': '1000', 'm³/h': ['5', '18'], 'gal-US/min': ['3.785411784', '60'] },
} as const satisfies Record<string, Record<string, Scale>>

export type UnitFamily = keyof typeof catalog
export type Unit = { [K in UnitFamily]: keyof typeof catalog[K] }[UnitFamily]
type Fraction = readonly [bigint, bigint]
function decimal(value: string): Fraction {
  if (typeof value !== 'string' || value.length > 128 || !/^[+-]?\d+(?:\.\d+)?$/.test(value))
    throw new RangeError('Use a decimal string of at most 128 characters.')
  const [whole, fraction = ''] = value.split('.')
  return [BigInt(whole + fraction), 10n ** BigInt(fraction.length)]
}

function scale(value: Fraction, factor: Fraction): Fraction {
  return [value[0] * factor[0], value[1] * factor[1]]
}

function add([a, b]: Fraction, [c, d]: Fraction): Fraction {
  return [a * d + c * b, b * d]
}

export function unitFamily(unit: Unit): UnitFamily {
  for (const family of Object.keys(catalog) as UnitFamily[]) if (Object.hasOwn(catalog[family], unit)) return family
  throw new RangeError('Unknown or ambiguous measurement unit.')
}

function definition(unit: Unit, family: UnitFamily) {
  const values: Readonly<Record<string, Scale>> = catalog[family]
  if (!Object.hasOwn(values, unit)) throw new RangeError('Cannot convert between different unit families.')
  const entry = values[unit]!
  const [n, d, offset = '0'] = typeof entry === 'string' ? [entry, '1'] : entry
  const [a, b] = decimal(n!)
  const [c, e] = decimal(d!)
  return { factor: [a * e, b * c] as const, offset: decimal(offset) }
}

/** Half-even rounding occurs only once, at the requested output scale. */
export function convert(input: string, from: Unit, to: Unit, options: { readonly precision?: number } = {}): string {
  const precision = options.precision ?? 32
  if (!Number.isSafeInteger(precision) || precision < 0 || precision > 100) throw new RangeError('Precision must be between 0 and 100.')
  const family = unitFamily(from)
  const source = definition(from, family)
  const target = definition(to, family)
  const base = scale(add(decimal(input), source.offset), source.factor)
  const [n, d] = add(scale(base, [target.factor[1], target.factor[0]]), [-target.offset[0], target.offset[1]])
  return roundedDecimal(n, d, precision)
}

function roundedDecimal(n: bigint, d: bigint, precision: number) {
  const magnitude = (n < 0n ? -n : n) * 10n ** BigInt(precision)
  let rounded = magnitude / d
  const twice = 2n * (magnitude % d)
  if (twice > d || twice === d && rounded % 2n === 1n) rounded++
  const digits = rounded.toString().padStart(precision + 1, '0')
  const fraction = precision ? digits.slice(-precision).replace(/0+$/, '') : ''
  return (n < 0n && rounded ? '-' : '') + (precision ? digits.slice(0, -precision) : digits) + (fraction ? '.' + fraction : '')
}

/** One versioned integer scale per family for exact comparisons, including recurring ratios. */
export function unitFactors(unit: Unit) {
  const family = unitFamily(unit)
  const entries = Object.keys(catalog[family]).map(key => {
    const { factor, offset } = definition(key as Unit, family)
    const [n, d] = factor
    const [a, b] = offset
    return { key, multiplier: n * b, offset: n * a, denominator: d * b }
  })
  function gcd(a: bigint, b: bigint): bigint {
    while (b) [a, b] = [b, a % b]
    return a
  }
  const denominator = entries.reduce((acc, item) => acc / gcd(acc, item.denominator) * item.denominator, 1n)
  return Object.fromEntries(entries.map(item => [item.key, {
    multiplier: String(item.multiplier * (denominator / item.denominator)),
    offset: String(item.offset * (denominator / item.denominator)),
  }]))
}

export type CustomUnit = `${string}.v${number}:${string}`
export type MeasurementUnit = Unit | CustomUnit
export type Factors = Readonly<Record<string, { readonly multiplier: string; readonly offset: string }>>

/** Use the exact same affine coefficients as indexed comparisons, including module-defined units. */
export function convertWithFactors(value: string, from: string, to: string, factors: Factors, precision: number) {
  if (!Number.isInteger(precision) || precision < 0 || precision > 100 ||
      !Object.hasOwn(factors, from) || !Object.hasOwn(factors, to)) throw new RangeError('Unsupported measurement conversion.')
  const source = factors[from]!
  const target = factors[to]!
  const [n, d] = decimal(value)
  return roundedDecimal(n * BigInt(source.multiplier) + d * (BigInt(source.offset) - BigInt(target.offset)),
    d * BigInt(target.multiplier), precision)
}
