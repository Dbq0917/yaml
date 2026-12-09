import { getOrigin, mergeLayers, mergeValues, parse, withLabel } from 'yaml'

describe('mergeLayers', () => {
  test('merges nested fields individually instead of replacing objects', () => {
    const base = { server: { host: '0.0.0.0', port: 8080 }, retries: 3 }
    const store = withLabel('store', { server: { port: 9090 } })
    const local = withLabel('local', { server: { host: 'localhost' } })

    const { value, sources } = mergeLayers([base, store, local])

    expect(value).toEqual({
      server: { host: 'localhost', port: 9090 },
      retries: 3
    })
    expect(sources).toEqual({
      server: { host: 'local', port: 'store' },
      retries: undefined
    })
  })

  test('later layers win at every depth', () => {
    const { value } = mergeLayers([
      withLabel('a', { db: { pool: { min: 1, max: 10 } } }),
      withLabel('b', { db: { pool: { max: 20 } } }),
      withLabel('c', { db: { pool: { max: 30, min: 5 } } })
    ])

    expect(value).toEqual({ db: { pool: { min: 5, max: 30 } } })
  })

  test('replaces arrays by default', () => {
    const { value, sources } = mergeLayers([
      withLabel('base', { hosts: ['a', 'b'], nested: { list: [1, 2] } }),
      withLabel('override', { hosts: ['c'], nested: { list: [3] } })
    ])

    expect(value).toEqual({ hosts: ['c'], nested: { list: [3] } })
    expect(sources).toEqual({
      hosts: ['override'],
      nested: { list: ['override'] }
    })
  })

  test('appends arrays when selected', () => {
    const { value, sources } = mergeLayers(
      [
        withLabel('base', { hosts: ['a', 'b'] }),
        withLabel('store', { hosts: ['c'] }),
        withLabel('local', { hosts: ['d'] })
      ],
      { arrayStrategy: 'append' }
    )

    expect(value).toEqual({ hosts: ['a', 'b', 'c', 'd'] })
    expect(sources).toEqual({
      hosts: ['base', 'base', 'store', 'local']
    })
  })

  test('supports a custom array strategy with the path', () => {
    const { value } = mergeLayers(
      [
        withLabel('base', {
          keep: [1, 2, 2],
          replace: ['x']
        }),
        withLabel('override', {
          keep: [2, 3],
          replace: ['y', 'z']
        })
      ],
      {
        arrayStrategy: (previous, incoming, path) =>
          path[0] === 'keep'
            ? Array.from(new Set(previous.concat(incoming)))
            : incoming
      }
    )

    expect(value).toEqual({
      keep: [1, 2, 3],
      replace: ['y', 'z']
    })
  })

  test('a custom strategy keeps provenance of retained entries', () => {
    const { value, sources } = mergeLayers(
      [
        withLabel('base', { roles: ['admin', 'guest'] }),
        withLabel('store', { roles: ['guest', 'owner'] })
      ],
      {
        arrayStrategy: (previous, incoming) =>
          Array.from(new Set(previous.concat(incoming)))
      }
    )

    expect(value).toEqual({ roles: ['admin', 'guest', 'owner'] })
    expect(getOrigin(sources, ['roles'])).toEqual(['base', 'base', 'store'])
  })

  test('replaces an object leaf with an incoming array and vice versa', () => {
    const { value } = mergeLayers([
      { feature: { enabled: true }, flags: [1] },
      withLabel('override', { feature: ['a'], flags: { on: true } })
    ])

    expect(value).toEqual({ feature: ['a'], flags: { on: true } })
  })

  test('tracks provenance for object and array leaves', () => {
    const { sources } = mergeLayers([
      withLabel('base', {
        a: 1,
        b: { c: 2 },
        list: [{ x: 1 }],
        tags: ['old']
      }),
      withLabel('store', {
        b: { d: 3 },
        list: [{ y: 2 }],
        tags: ['new']
      })
    ])

    expect(getOrigin(sources, ['a'])).toBe('base')
    expect(getOrigin(sources, ['b', 'c'])).toBe('base')
    expect(getOrigin(sources, ['b', 'd'])).toBe('store')
    expect(getOrigin(sources, ['list', 0])).toEqual({ y: 'store' })
    expect(getOrigin(sources, ['tags', 0])).toBe('store')
    expect(getOrigin(sources, ['missing', 'path'])).toBeUndefined()
  })

  test('getOrigin returns undefined without source tracking', () => {
    const { sources } = mergeLayers([{ a: 1 }], { trackSources: false })
    expect(sources).toBeNull()
    expect(getOrigin(sources, ['a'])).toBeUndefined()
  })

  test('merges nested objects and appended arrays without source tracking', () => {
    const { value, sources } = mergeLayers(
      [
        withLabel('base', {
          service: { network: { host: 'a', port: 1 } },
          hosts: [{ id: 1 }]
        }),
        withLabel('store', {
          service: { network: { port: 2 } },
          hosts: [{ id: 2 }]
        })
      ],
      { trackSources: false, arrayStrategy: 'append' }
    )

    expect(value).toEqual({
      service: { network: { host: 'a', port: 2 } },
      hosts: [{ id: 1 }, { id: 2 }]
    })
    expect(sources).toBeNull()
  })

  test('does not mutate input layers and shares no references', () => {
    const base = { server: { port: 8080 }, hosts: [1, { x: 2 }] }
    const baseSnapshot = structuredClone(base)
    const override = withLabel('store', {
      server: { host: 'local' },
      hosts: [3]
    })

    const { value } = mergeLayers([base, override])
    ;(value as any).server.port = 1
    ;(value as any).hosts[0] = 9

    expect(base).toEqual(baseSnapshot)
    expect(override.value).toEqual({
      server: { host: 'local' },
      hosts: [3]
    })
  })

  test('copies appended array entries instead of referencing inputs', () => {
    const base = withLabel('base', { items: [{ id: 1 }] })
    const incoming = withLabel('store', { items: [{ id: 2 }] })

    const { value } = mergeLayers([base, incoming], {
      arrayStrategy: 'append'
    })
    ;(value as any).items[1].id = 42

    expect((incoming.value as any).items[0].id).toBe(2)
  })

  test('handles non-object roots and scalar replacements', () => {
    expect(mergeLayers([withLabel('a', 1), withLabel('b', 2)]).value).toBe(2)
    expect(
      mergeLayers([withLabel('a', { x: 1 }), withLabel('b', 42)]).value
    ).toBe(42)
    expect(mergeLayers([] as unknown[])).toEqual({
      value: undefined,
      sources: null
    })
  })

  test('treats null as a leaf value', () => {
    const { value, sources } = mergeLayers([
      withLabel('a', { meta: { keep: true } }),
      withLabel('b', { meta: null })
    ])

    expect(value).toEqual({ meta: null })
    expect(getOrigin(sources, ['meta'])).toBe('b')
  })

  test('guards against prototype pollution through __proto__', () => {
    mergeLayers([JSON.parse('{"__proto__": {"polluted": true}}'), { safe: 1 }])

    expect(({} as any).polluted).toBeUndefined()
  })

  test('mergeValues returns only the value without tracking', () => {
    const merged = mergeValues<{ a: number; b: number }>([{ a: 1 }, { b: 2 }])
    expect(merged).toEqual({ a: 1, b: 2 })
  })

  test('works on values parsed from YAML documents', () => {
    const base = parse(`
server:
  host: 0.0.0.0
  port: 8080
hosts:
  - base
`)
    const override = parse(`
server:
  port: 9090
hosts:
  - override
`)

    const { value } = mergeLayers([
      withLabel('base', base),
      withLabel('store', override)
    ])

    expect(value).toEqual({
      server: { host: '0.0.0.0', port: 9090 },
      hosts: ['override']
    })
  })

  test('merges one thousand layers well within the time budget', () => {
    const layers = Array.from({ length: 1000 }, (_, index) =>
      withLabel(`layer-${index}`, {
        section: { field: index },
        tags: [`tag-${index}`],
        leaf: index
      })
    )

    const start = performance.now()
    const { value, sources } = mergeLayers(layers, {
      arrayStrategy: 'append'
    })
    const elapsed = performance.now() - start

    expect((value as any).section.field).toBe(999)
    expect((value as any).tags).toHaveLength(1000)
    expect((sources as any).tags[999]).toBe('layer-999')
    expect(elapsed).toBeLessThan(2000)
  })
})
