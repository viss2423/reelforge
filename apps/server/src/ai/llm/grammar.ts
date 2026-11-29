/**
 * JSON Schema → GBNF grammar for *compact* JSON (no whitespace between tokens).
 *
 * llama.cpp's own converter (used for `response_format: json_schema`) lets the model put
 * newlines and indentation between every key and value, and Qwen does: about 40 % of the
 * generated tokens of a typical answer were whitespace, and generation is the slow part on
 * an iGPU. This converter covers the subset our prompts use (objects, arrays, strings with
 * length bounds / enums / simple anchored patterns, bounded integers and numbers, booleans,
 * null, `anyOf`, type unions); anything else returns `undefined` and the caller falls back
 * to `response_format` (same output, just slower).
 *
 * Object properties come out required-first (in declared order), then any subset of the
 * optional ones in declared order — JSON key order carries no meaning.
 */

type Schema = Record<string, unknown>

class Unsupported extends Error {}

const lit = (s: string): string => JSON.stringify(s)

/** A GBNF literal that matches the JSON encoding of `v`. */
const jsonLiteral = (v: unknown): string => lit(JSON.stringify(v))

const CHAR = String.raw`[^"\\\x7F\x00-\x1F] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F]{4})`
const INT = String.raw`"-"? ([0-9] | [1-9] [0-9]{0,15})`
const FRAC = String.raw`"." [0-9]{1,6}`
const NUMBER = String.raw`${INT} (${FRAC})? ([eE] [-+]? [0-9]{1,3})?`
/** Largest integer range spelled out as an alternation of literals. */
const MAX_ENUMERATED = 1000

const rep = (min: number, max: number | undefined): string => {
  if (max === undefined) return min === 0 ? '*' : min === 1 ? '+' : `{${min},}`
  if (min === max) return min === 1 ? '' : `{${min}}`
  if (min === 0 && max === 1) return '?'
  return `{${min},${max}}`
}

/* ------------------------------------------------------------------ patterns */

/**
 * Converts an anchored regex made of literals, escapes, character classes and quantifiers
 * (`^#?[^\s#]{2,30}$`, `^#[0-9a-fA-F]{6}$`) into a GBNF sequence for the string's body.
 * Characters that need escaping in JSON (`"` and `\`) are never produced.
 */
export const patternToGbnf = (pattern: string): string => {
  if (!pattern.startsWith('^') || !pattern.endsWith('$')) throw new Unsupported(pattern)
  const src = pattern.slice(1, -1)
  const out: string[] = []
  const classEsc = (c: string): string => {
    if (c === 's') return String.raw` \t\n\r`
    if (c === 'd') return '0-9'
    if (c === 'w') return 'a-zA-Z0-9_'
    if (/[\\\]\-^]/.test(c)) return `\\${c}`
    if (/[.$+*?()[{}|/#"]/.test(c)) return c === '"' ? '\\"' : c
    throw new Unsupported(`\\${c}`)
  }
  let i = 0
  while (i < src.length) {
    let atom: string
    const c = src[i]!
    if (c === '[') {
      const end = src.indexOf(']', i + 2)
      if (end < 0) throw new Unsupported(pattern)
      let body = src.slice(i + 1, end)
      const negated = body.startsWith('^')
      if (negated) body = body.slice(1)
      let cls = ''
      for (let k = 0; k < body.length; k++) {
        const ch = body[k]!
        if (ch === '\\') cls += classEsc(body[++k] ?? '')
        else if (ch === '"') cls += '\\"'
        else if (ch === '[' || ch === ']') cls += `\\${ch}`
        else cls += ch
      }
      // A JSON string body can never contain a raw quote, backslash or control char.
      atom = negated ? `[^${cls}"\\\\\\x00-\\x1F]` : `[${cls}]`
      if (!negated && /["\\]/.test(body.replace(/\\./g, ''))) throw new Unsupported(pattern)
      i = end + 1
    } else if (c === '\\') {
      const e = src[i + 1] ?? ''
      if ('sdw'.includes(e)) atom = `[${classEsc(e)}]`
      else if (/[.$+*?()[\]{}|/^\-#]/.test(e)) atom = lit(e)
      else throw new Unsupported(pattern)
      i += 2
    } else if ('()|.*+'.includes(c) && c !== '*' && c !== '+') {
      throw new Unsupported(pattern)
    } else if (c === '"' || c === '\\' || '?*+{'.includes(c)) {
      throw new Unsupported(pattern)
    } else {
      atom = lit(c)
      i++
    }
    // Quantifier.
    const q = src[i]
    if (q === '?' || q === '*' || q === '+') {
      atom += q
      i++
    } else if (q === '{') {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(src.slice(i))
      if (!m) throw new Unsupported(pattern)
      const min = Number(m[1])
      const max = m[2] === undefined ? min : m[2] === '' ? undefined : Number(m[2])
      atom = `${atom}${rep(min, max) || ''}`
      i += m[0].length
    }
    out.push(atom)
  }
  return out.join(' ') || '""'
}

/* ------------------------------------------------------------------ builder */

class Builder {
  readonly rules = new Map<string, string>()
  readonly #byBody = new Map<string, string>()
  #n = 0

  rule(body: string, hint = 'r'): string {
    const known = this.#byBody.get(body)
    if (known) return known
    const name = `${hint.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'r'}-${this.#n++}`
    this.rules.set(name, body)
    this.#byBody.set(body, name)
    return name
  }

  string(s: Schema): string {
    if (Array.isArray(s.enum)) return s.enum.map(jsonLiteral).join(' | ')
    if (typeof s.pattern === 'string') return `"\\"" ${patternToGbnf(s.pattern)} "\\""`
    if (s.format !== undefined) throw new Unsupported('format')
    const min = typeof s.minLength === 'number' ? s.minLength : 0
    const max = typeof s.maxLength === 'number' ? s.maxLength : undefined
    const ch = this.rule(CHAR, 'char')
    return `"\\"" ${ch}${rep(min, max)} "\\""`
  }

  integer(s: Schema): string {
    if (Array.isArray(s.enum)) return s.enum.map(jsonLiteral).join(' | ')
    const lo = typeof s.minimum === 'number' ? Math.ceil(s.minimum) : undefined
    const hi = typeof s.maximum === 'number' ? Math.floor(s.maximum) : undefined
    if (lo !== undefined && hi !== undefined && hi >= lo && hi - lo < MAX_ENUMERATED) {
      return Array.from({ length: hi - lo + 1 }, (_, k) => lit(String(lo + k))).join(' | ')
    }
    if (lo !== undefined && lo >= 0) return String.raw`([0-9] | [1-9] [0-9]{0,15})`
    return INT
  }

  number(s: Schema): string {
    if (Array.isArray(s.enum)) return s.enum.map(jsonLiteral).join(' | ')
    const lo = typeof s.minimum === 'number' ? s.minimum : undefined
    const hi = typeof s.maximum === 'number' ? s.maximum : undefined
    if (
      lo !== undefined &&
      hi !== undefined &&
      Number.isInteger(lo) &&
      Number.isInteger(hi) &&
      hi > lo &&
      hi - lo < MAX_ENUMERATED
    ) {
      // Integer part lo…hi-1 with an optional fraction, or exactly hi.
      const below = Array.from({ length: hi - lo }, (_, k) => lit(String(lo + k))).join(' | ')
      return `(${below}) (${FRAC})? | ${lit(String(hi))}`
    }
    return NUMBER
  }

  array(s: Schema): string {
    const item = this.value((s.items as Schema | undefined) ?? {})
    const min = typeof s.minItems === 'number' ? s.minItems : 0
    const max = typeof s.maxItems === 'number' ? s.maxItems : undefined
    if (max === 0) return '"[" "]"'
    const tail = (lo: number): string => {
      const r = rep(lo, max === undefined ? undefined : max - 1)
      return r === '' ? `"," ${item}` : `("," ${item})${r}`
    }
    if (min === 0) {
      const more = max === 1 ? '' : ` ${tail(0)}`
      return `"[" (${item}${more})? "]"`
    }
    const more = max === 1 ? '' : ` ${tail(min - 1)}`
    return `"[" ${item}${more} "]"`
  }

  object(s: Schema): string {
    const props = (s.properties as Record<string, Schema> | undefined) ?? {}
    const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : [])
    const names = Object.keys(props)
    const kv = (k: string): string => this.rule(`${jsonLiteral(k)} ":" ${this.value(props[k]!)}`, k)
    const req = names.filter((k) => required.has(k)).map(kv)
    const opt = names.filter((k) => !required.has(k)).map(kv)
    if (req.length) {
      return `"{" ${[req.join(' "," '), ...opt.map((o) => `("," ${o})?`)].join(' ')} "}"`
    }
    if (!opt.length) return '"{" "}"'
    // No required key: any (ordered) subset, including none.
    const alts = opt.map((o, i) => [o, ...opt.slice(i + 1).map((x) => `("," ${x})?`)].join(' '))
    return `"{" (${alts.join(' | ')})? "}"`
  }

  value(s: Schema): string {
    if (s.$ref !== undefined || s.allOf !== undefined || s.not !== undefined)
      throw new Unsupported('$ref/allOf/not')
    if ('const' in s) return jsonLiteral(s.const)
    const variants = (s.anyOf ?? s.oneOf) as Schema[] | undefined
    if (Array.isArray(variants)) return this.rule(variants.map((v) => this.value(v)).join(' | '))
    if (Array.isArray(s.type)) {
      return this.rule((s.type as string[]).map((t) => this.value({ ...s, type: t })).join(' | '))
    }
    if (Array.isArray(s.enum) && s.type === undefined) return s.enum.map(jsonLiteral).join(' | ')
    switch (s.type) {
      case 'object':
        return this.rule(this.object(s), 'obj')
      case 'array':
        return this.rule(this.array(s), 'arr')
      case 'string':
        return this.rule(this.string(s), 'str')
      case 'integer':
        return this.rule(this.integer(s), 'int')
      case 'number':
        return this.rule(this.number(s), 'num')
      case 'boolean':
        return '("true" | "false")'
      case 'null':
        return '"null"'
      default:
        throw new Unsupported(`type ${String(s.type)}`)
    }
  }
}

/** Compact-JSON GBNF for `schema`, or undefined when it uses unsupported keywords. */
export const schemaToGbnf = (schema: object): string | undefined => {
  try {
    const b = new Builder()
    const root = b.value(schema as Schema)
    return [`root ::= ${root}`, ...[...b.rules].map(([n, body]) => `${n} ::= ${body}`)].join('\n')
  } catch (err) {
    if (err instanceof Unsupported) return undefined
    throw err
  }
}
