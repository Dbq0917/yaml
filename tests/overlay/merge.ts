import { overlay } from 'yaml'
const { mergeLayers, parseLayers, preserveStringify } = overlay

describe('overlay mergeLayers', () => {
  const base = `# store defaults
service:
  name: generic
  retries: 3
  timeout: 30
features:
  cache: true
`

  test('later layers override earlier ones, maps merge recursively', () => {
    const result = mergeLayers([
      { name: 'base.yml', source: base },
      {
        name: 'store-a.yml',
        source: 'service:\n  retries: 5\n  region: cn-east\n'
      }
    ])

    const value = result.doc.toJS() as Record<string, any>
    expect(value.service).toMatchObject({
      name: 'generic',
      retries: 5,
      timeout: 30,
      region: 'cn-east'
    })
  })

  test('provenance records full override history and source lines', () => {
    const result = mergeLayers([
      { name: 'base.yml', source: base },
      { name: 'a.yml', source: 'service:\n  retries: 5\n' },
      { name: 'b.yml', source: 'service:\n  retries: 9\n' }
    ])

    const entry = result.provenance.find(e => e.path === 'service.retries')
    expect(entry?.history).toEqual([
      { layer: 'base.yml', line: 4 },
      { layer: 'a.yml', line: 2 },
      { layer: 'b.yml', line: 2 }
    ])
    expect(entry?.origin).toEqual({ layer: 'b.yml', line: 2 })
  })

  test('merged output keeps base comments and untouched formatting', () => {
    const result = mergeLayers([
      { name: 'base.yml', source: base },
      { name: 'a.yml', source: 'service:\n  retries: 5\n' }
    ])
    const out = preserveStringify(result.baseLayer)
    expect(out).toContain('# store defaults')
    expect(out).toMatch(/retries: 5/)
    expect(out).toMatch(/name: generic/)
    expect(out).toMatch(/timeout: 30/)
  })

  test('sequences are replaced by default and concatenated when requested', () => {
    const seqBase = `items:\n  - one\n  - two\n`
    const replaced = mergeLayers([
      { name: 'b.yml', source: seqBase },
      { name: 'o.yml', source: 'items:\n  - three\n' }
    ])
    expect(replaced.doc.toJS().items).toEqual(['three'])

    const concatenated = mergeLayers(
      [
        { name: 'b.yml', source: seqBase },
        { name: 'o.yml', source: 'items:\n  - three\n' }
      ],
      { sequenceStrategy: 'concat' }
    )
    expect(concatenated.doc.toJS().items).toEqual([
      'one',
      'two',
      'three'
    ])
  })

  test('resolves overlay aliases so references never dangle', () => {
    const result = mergeLayers([
      { name: 'b.yml', source: 'a:\n  x: 1\n' },
      {
        name: 'o.yml',
        source:
          'shared: &s\n  host: db\n  port: 5432\nprimary: *s\n'
      }
    ])
    const value = result.doc.toJS() as Record<string, any>
    expect(value.primary).toEqual({ host: 'db', port: 5432 })

    const reparsed = parseLayers([
      {
        name: 'out.yml',
        source: preserveStringify(result.baseLayer)
      }
    ])
    expect(reparsed.hasErrors).toBe(false)
  })

  test('resolves an overlay alias against a base-layer anchor', () => {
    const result = mergeLayers([
      {
        name: 'b.yml',
        source: 'common: &c\n  region: cn-east\nservice:\n  name: g\n'
      },
      { name: 'o.yml', source: 'service:\n  region: *c\n' }
    ])
    const value = result.doc.toJS() as Record<string, any>
    expect(value.service.region).toEqual({ region: 'cn-east' })

    const reparsed = parseLayers([
      { name: 'out.yml', source: preserveStringify(result.baseLayer) }
    ])
    expect(reparsed.hasErrors).toBe(false)
  })

  test('understands merge keys inside any layer', () => {
    const result = mergeLayers([
      {
        name: 'b.yml',
        source:
          'common: &c\n  timeout: 30\n  retries: 3\nservice:\n  <<: *c\n  name: g\n'
      },
      { name: 'o.yml', source: 'service:\n  retries: 9\n' }
    ])
    const value = result.doc.toJS() as Record<string, any>
    expect(value.service).toMatchObject({
      timeout: 30,
      retries: 9,
      name: 'g'
    })
  })

  test('keeps original flow padding for both compact and spaced forms', () => {
    const base = `svc:
  padded: [ a, b ]
  compact: [x, y]
  keep: 1
`
    const result = mergeLayers([
      { name: 'b.yml', source: base },
      { name: 'o.yml', source: 'svc:\n  keep: 2\n' }
    ])
    const out = preserveStringify(result.baseLayer)
    expect(out).toContain('padded: [ a, b ]')
    expect(out).toContain('compact: [x, y]')
  })

  test('retains inline comment spacing inside a re-rendered subtree', () => {
    const base = `svc:
  name: generic    # four spaces
  retries: 3
`
    const result = mergeLayers([
      { name: 'b.yml', source: base },
      { name: 'o.yml', source: 'svc:\n  retries: 5\n' }
    ])
    const out = preserveStringify(result.baseLayer)
    expect(out).toContain('name: generic    # four spaces')
  })

  test('propagates parse diagnostics from all layers', () => {
    const result = mergeLayers([
      { name: 'b.yml', source: 'a: 1\na: 2\n' },
      { name: 'o.yml', source: 'x: 1\nx: 2\n' }
    ])
    expect(
      result.diagnostics.filter(d => d.code === 'DUPLICATE_KEY')
    ).toHaveLength(2)
  })
})
