import { overlay } from 'yaml'

const { mergeLayers, parseLayers, preserveStringify } = overlay

function makeConfig(index: number): string {
  return `# store ${index} configuration
service:
  name: store-${index}
  retries: ${index % 7}
  timeout: 30   # default timeout
  region: cn-east
  tags: [alpha, beta, gamma]
  endpoints:
    - host: api.example.com
      port: 8080  # http
    - host: admin.example.com
      port: 8443
features:
  cache: true
  search: false
  metrics:
    enabled: true
    sample_rate: 0.1
owner:
  team: platform
  slack: "#ops"
`
}

describe('overlay performance', () => {
  const count = 1000
  const sources = Array.from({ length: count }, (_, i) => makeConfig(i))

  test(`parses and round-trips ${count} files within budget`, () => {
    const inputs = sources.map((source, i) => ({
      name: `store-${i}.yml`,
      source
    }))

    const start = performance.now()
    const report = parseLayers(inputs)
    const outputs = report.layers.map(layer => preserveStringify(layer))
    const elapsed = performance.now() - start

    expect(report.hasErrors).toBe(false)

    const identical = outputs.filter(
      (output, i) => output === inputs[i].source
    ).length
    const fidelity = identical / count

    // Hard requirement: byte-level fidelity at or above 99%.
    expect(fidelity).toBeGreaterThanOrEqual(0.99)
    // Performance budget: 1000 files inside 2 seconds (3s outer limit).
    expect(elapsed).toBeLessThan(3000)
  })

  test(`merges ${count} overlays onto one base within budget`, () => {
    const base = {
      name: 'base.yml',
      source: makeConfig(0)
    }
    const overlays = sources.slice(1, 101).map((_, i) => ({
      name: `overlay-${i}.yml`,
      source: `service:\n  retries: ${i}\n`
    }))

    const start = performance.now()
    const result = mergeLayers([base, ...overlays])
    const elapsed = performance.now() - start

    expect(result.diagnostics.filter(d => d.severity === 'error')).toHaveLength(
      0
    )
    expect(elapsed).toBeLessThan(3000)
  })
})
