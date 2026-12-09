import { overlay } from 'yaml'
const { parseLayers, preserveStringify } = overlay

function roundTrip(source: string): string {
  const report = parseLayers([{ name: 'test.yml', source }])
  expect(report.hasErrors).toBe(false)
  return preserveStringify(report.layers[0])
}

describe('overlay preserveStringify', () => {
  test('reproduces a typical configuration byte-for-byte', () => {
    const src = `# header comment
service:
  name: order-svc
  retries: 3   # three spaces before this comment
  tags:
    - alpha
    - beta
  owner:
    team: platform
    slack: "#ops"
`
    expect(roundTrip(src)).toBe(src)
  })

  test('keeps non-standard indentation width', () => {
    const src = `root:
    child:
        deep: 1
    seq:
        - x
        - y
`
    expect(roundTrip(src)).toBe(src)
  })

  test('keeps blank lines and leading/trailing comments', () => {
    const src = `# leading

a: 1 # trailing
# between
b:
  # inner
  c: 2

# footer
`
    expect(roundTrip(src)).toBe(src)
  })

  test('keeps anchors, aliases and merge keys', () => {
    const src = `base: &b
  x: 1
  y: 2
copy: *b
merged:
  <<: *b
  y: 99
`
    const report = parseLayers([{ name: 't.yml', source: src }])
    expect(report.diagnostics).toHaveLength(0)
    expect(preserveStringify(report.layers[0])).toBe(src)
  })

  test('keeps block and folded scalar layout', () => {
    const src = `literal: |
  line one
  line two
folded: >
  a paragraph
  wrapped
`
    expect(roundTrip(src)).toBe(src)
  })

  test('keeps flow collection spacing and quote styles', () => {
    const src = `flowmap: {a: 1, b: 2}
flowseq: [1, 2, 3]
single: 'it''s'
double: "say\\nhi"
`
    expect(roundTrip(src)).toBe(src)
  })

  test('keeps document directives and markers', () => {
    const src = `---
a: 1
...
`
    expect(roundTrip(src)).toBe(src)
  })

  test('preserves key order without sorting', () => {
    const src = `zebra: 1
apple: 2
mango: 3
`
    expect(roundTrip(src)).toBe(src)
  })

  test('returns empty and comment-only inputs unchanged', () => {
    for (const src of ['', '\n', '# only comment\n']) {
      const report = parseLayers([{ name: 'empty.yml', source: src }])
      expect(preserveStringify(report.layers[0])).toBe(src)
    }
  })
})
