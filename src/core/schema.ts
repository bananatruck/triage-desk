// A small runtime schema validator with static types.
// Every model reply and every tool argument passes through one of these before the pipeline uses it,
// and every error names the exact path, so the message sent back to the model can say what to fix.

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] }

export interface Schema<T> {
  readonly description: string
  parse(input: unknown, path?: string): Result<T>
}

export type Infer<S> = S extends Schema<infer T> ? T : never

function at(path: string): string {
  return path === '' ? 'reply' : path
}

function typeName(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

export function str(opts: { min?: number; max?: number; pattern?: RegExp } = {}): Schema<string> {
  const { min = 0, max = Infinity, pattern } = opts
  return {
    description: 'string',
    parse(input, path = '') {
      if (typeof input !== 'string') return { ok: false, errors: [`${at(path)}: expected string, got ${typeName(input)}`] }
      const len = input.trim().length
      if (len < min) return { ok: false, errors: [`${at(path)}: must have at least ${min} characters`] }
      if (input.length > max) return { ok: false, errors: [`${at(path)}: must have at most ${max} characters, got ${input.length}`] }
      if (pattern && !pattern.test(input)) return { ok: false, errors: [`${at(path)}: does not match ${String(pattern)}`] }
      return { ok: true, value: input }
    },
  }
}

export function int(opts: { min?: number; max?: number } = {}): Schema<number> {
  const { min = -Infinity, max = Infinity } = opts
  return {
    description: 'integer',
    parse(input, path = '') {
      if (typeof input !== 'number' || !Number.isInteger(input)) {
        return { ok: false, errors: [`${at(path)}: expected integer, got ${typeName(input)}`] }
      }
      if (input < min || input > max) return { ok: false, errors: [`${at(path)}: must be between ${min} and ${max}, got ${input}`] }
      return { ok: true, value: input }
    },
  }
}

export function bool(): Schema<boolean> {
  return {
    description: 'boolean',
    parse(input, path = '') {
      return typeof input === 'boolean' ? { ok: true, value: input } : { ok: false, errors: [`${at(path)}: expected boolean, got ${typeName(input)}`] }
    },
  }
}

export function literal<const T extends string>(value: T): Schema<T> {
  return {
    description: JSON.stringify(value),
    parse(input, path = '') {
      return input === value
        ? { ok: true, value }
        : { ok: false, errors: [`${at(path)}: expected ${JSON.stringify(value)}, got ${JSON.stringify(input)}`] }
    },
  }
}

export function oneOf<const T extends readonly string[]>(values: T): Schema<T[number]> {
  return {
    description: values.map((v) => JSON.stringify(v)).join(' | '),
    parse(input, path = '') {
      return typeof input === 'string' && (values as readonly string[]).includes(input)
        ? { ok: true, value: input as T[number] }
        : { ok: false, errors: [`${at(path)}: expected one of ${values.join(', ')}, got ${JSON.stringify(input)}`] }
    },
  }
}

export function arr<T>(item: Schema<T>, opts: { min?: number; max?: number } = {}): Schema<T[]> {
  const { min = 0, max = Infinity } = opts
  return {
    description: `${item.description}[]`,
    parse(input, path = '') {
      if (!Array.isArray(input)) return { ok: false, errors: [`${at(path)}: expected array, got ${typeName(input)}`] }
      if (input.length < min) return { ok: false, errors: [`${at(path)}: must have at least ${min} items, got ${input.length}`] }
      if (input.length > max) return { ok: false, errors: [`${at(path)}: must have at most ${max} items, got ${input.length}`] }
      const out: T[] = []
      const errors: string[] = []
      input.forEach((v, i) => {
        const r = item.parse(v, `${path}[${i}]`)
        if (r.ok) out.push(r.value)
        else errors.push(...r.errors)
      })
      return errors.length > 0 ? { ok: false, errors } : { ok: true, value: out }
    },
  }
}

const OPTIONAL = Symbol('optional')
export interface OptionalSchema<T> extends Schema<T | undefined> {
  readonly [OPTIONAL]: true
}

export function optional<T>(inner: Schema<T>): OptionalSchema<T> {
  return {
    [OPTIONAL]: true,
    description: `${inner.description}?`,
    parse(input, path = '') {
      return input === undefined ? { ok: true, value: undefined } : inner.parse(input, path)
    },
  }
}

type Shape = Record<string, Schema<unknown>>
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends OptionalSchema<unknown> ? K : never }[keyof S]
type RequiredKeys<S extends Shape> = Exclude<keyof S, OptionalKeys<S>>
export type ObjectOf<S extends Shape> = { [K in RequiredKeys<S>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Exclude<Infer<S[K]>, undefined> }

/** An object schema. Unknown keys are rejected, so a typo in a model reply is reported instead of ignored. */
export function obj<S extends Shape>(shape: S): Schema<ObjectOf<S>> {
  return {
    description: `{ ${Object.keys(shape).join(', ')} }`,
    parse(input, path = '') {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return { ok: false, errors: [`${at(path)}: expected object, got ${typeName(input)}`] }
      }
      const record = input as Record<string, unknown>
      const out: Record<string, unknown> = {}
      const errors: string[] = []
      for (const [key, schema] of Object.entries(shape)) {
        const child = path === '' ? key : `${path}.${key}`
        if (!Object.hasOwn(record, key) || record[key] === undefined) {
          if (OPTIONAL in schema) continue
          errors.push(`${child}: required`)
          continue
        }
        const r = schema.parse(record[key], child)
        if (r.ok) out[key] = r.value
        else errors.push(...r.errors)
      }
      for (const key of Object.keys(record)) {
        if (!Object.hasOwn(shape, key)) errors.push(`${path === '' ? key : `${path}.${key}`}: unknown field`)
      }
      return errors.length > 0 ? { ok: false, errors } : { ok: true, value: out as ObjectOf<S> }
    },
  }
}

/** A union discriminated by a string field, so errors come from the branch the input asked for. */
export function tagged<K extends string, B extends Record<string, Schema<unknown>>>(
  key: K,
  branches: B,
): Schema<Infer<B[keyof B]>> {
  return {
    description: Object.values(branches).map((b) => b.description).join(' | '),
    parse(input, path = '') {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return { ok: false, errors: [`${at(path)}: expected object, got ${typeName(input)}`] }
      }
      const tag = (input as Record<string, unknown>)[key]
      const child = path === '' ? key : `${path}.${key}`
      // Own keys only: an inherited name such as "constructor" is an unknown tag, not a branch.
      if (typeof tag !== 'string' || !Object.hasOwn(branches, tag)) {
        return { ok: false, errors: [`${child}: expected one of ${Object.keys(branches).join(', ')}, got ${JSON.stringify(tag)}`] }
      }
      return branches[tag]!.parse(input, path) as Result<Infer<B[keyof B]>>
    },
  }
}

export function refine<T>(inner: Schema<T>, check: (value: T) => string[]): Schema<T> {
  return {
    description: inner.description,
    parse(input, path = '') {
      const r = inner.parse(input, path)
      if (!r.ok) return r
      const errors = check(r.value)
      return errors.length > 0 ? { ok: false, errors } : r
    },
  }
}
