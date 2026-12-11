import * as YAML from 'yaml'

describe('independent export', () => {
  const shared = {
    retries: 3,
    timeout: 30,
    region: 'cn-east',
    tags: ['alpha', 'beta', 'gamma'],
    endpoints: [
      { host: 'api.example.com', port: 8080 },
      { host: 'admin.example.com', port: 8443 }
    ]
  }

  test('stringify() expands repeated objects by default', () => {
    const sites = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [
        `t${String(i + 1).padStart(2, '0')}`,
        shared
      ])
    )
    const out = YAML.stringify(sites)
    expect(out).not.toContain('&')
    expect(out).not.toContain('*')
    expect(out.match(/retries: 3/g)).toHaveLength(20)
    expect(new YAML.Document(sites).toString()).toBe(out)

    const parsed = YAML.parse(out)
    parsed.t07.retries = 9
    expect(parsed.t01.retries).toBe(3)
  })

  test('aliasDuplicateObjects may be enabled explicitly', () => {
    const shared = { retries: 3 }
    const sites = { t01: shared, t02: shared }
    expect(YAML.stringify(sites, { aliasDuplicateObjects: true })).toBe(
      't01: &a1\n  retries: 3\nt02: *a1\n'
    )
  })

  test('circular references still use aliases', () => {
    const root: any = { name: 'root' }
    root.self = root
    expect(YAML.stringify(root)).toContain('*a1')
  })

  test('document toString() may expand existing aliases', () => {
    const doc = YAML.parseDocument('t01: &a { retries: 3 }\nt02: *a\n')
    const out = doc.toString({ aliasDuplicateObjects: false })
    expect(out).toBe('t01:\n  retries: 3\nt02:\n  retries: 3\n')
    expect(YAML.stringify(doc, { aliasDuplicateObjects: false })).toBe(out)
  })
})

describe('stream parse errors', () => {
  test('one unresolved alias does not hide the other documents', () => {
    const docs = Array.from({ length: 30 }, (_, i) =>
      i === 11 ? 'id: t12\nref: *missing\n' : `id: t${i + 1}\nvalue: ${i}\n`
    )
    const parsed = YAML.parseAllDocuments(docs.join('---\n'))
    expect(parsed).toHaveLength(30)

    expect(parsed[11].errors).toHaveLength(1)
    expect(parsed[11].errors[0]).toMatchObject({
      code: 'UNRESOLVED_ALIAS',
      docIndex: 12
    })
    expect(parsed[11].errors[0].linePos?.[0]).toEqual({ line: 35, col: 6 })

    let good = 0
    let bad = 0
    for (const doc of parsed) {
      try {
        doc.toJS()
        good += 1
      } catch (error) {
        bad += 1
        expect(error).toMatchObject({
          code: 'UNRESOLVED_ALIAS',
          docIndex: 12
        })
      }
    }
    expect({ good, bad }).toEqual({ good: 29, bad: 1 })
  })
})
