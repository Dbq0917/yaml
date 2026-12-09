import { overlay } from 'yaml'
const { formatDiagnostic, parseLayers } = overlay

describe('overlay parseLayers diagnostics', () => {
  test('reports every duplicate key with layer and line', () => {
    const report = parseLayers([
      { name: 'base.yml', source: 'foo: 1\nbar: 2\nfoo: 3\nfoo: 5\n' },
      {
        name: 'store.yml',
        source: 'nested:\n  x: 1\n  x: 2\n  x: 3\n'
      }
    ])

    const duplicates = report.diagnostics.filter(
      d => d.code === 'DUPLICATE_KEY'
    )
    expect(duplicates).toHaveLength(4)
    expect(duplicates.map(d => [d.layer, d.line])).toEqual([
      ['base.yml', 3],
      ['base.yml', 4],
      ['store.yml', 3],
      ['store.yml', 4]
    ])
    expect(report.hasErrors).toBe(true)
  })

  test('a stray trailing colon is an error, not a silent null', () => {
    const report = parseLayers([
      { name: 'bad.yml', source: 'param: value:\nok: 1\n' }
    ])
    const error = report.diagnostics.find(
      d => d.severity === 'error'
    )
    expect(error).toMatchObject({
      layer: 'bad.yml',
      line: 1,
      col: 8
    })
  })

  test('anchors, aliases and merge keys are not errors', () => {
    const report = parseLayers([
      {
        name: 'ok.yml',
        source: 'b: &b\n  x: 1\nc: *b\nm:\n  <<: *b\n  y: 2\n'
      }
    ])
    expect(report.diagnostics).toHaveLength(0)
    expect(report.hasErrors).toBe(false)
  })

  test('retains a line counter and CST on each parsed layer', () => {
    const report = parseLayers([
      { name: 't.yml', source: 'a: 1\nb: 2\n' }
    ])
    const layer = report.layers[0]
    expect(layer.lineCounter.linePos(0).line).toBe(1)
    expect(layer.cst.length).toBeGreaterThan(0)
    expect(layer.cstDocument?.type).toBe('document')
  })

  test('formats diagnostics in a greppable shape', () => {
    const report = parseLayers([
      { name: 't.yml', source: 'a: 1\na: 2\n' }
    ])
    expect(formatDiagnostic(report.diagnostics[0])).toMatch(
      /^t\.yml:2:1: DUPLICATE_KEY:/
    )
  })
})
