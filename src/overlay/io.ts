import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { parseLayers } from './parse.ts'
import { preserveStringify } from './preserve.ts'
import type { LayerDiagnostic, LayerInput } from './types.ts'

/** Read a YAML file from disk into a named {@link LayerInput}. */
export function readLayer(path: string): LayerInput {
  return { name: path, source: readFileSync(resolve(path), 'utf8') }
}

/** Read several YAML files as ordered layers. */
export function readLayers(paths: readonly string[]): LayerInput[] {
  return paths.map(readLayer)
}

/**
 * Parse one YAML source and return it re-serialized with all original
 * comments, indentation and key order preserved byte-for-byte.
 */
export function roundTrip(source: string, name = '<stdin>'): {
  output: string
  diagnostics: LayerDiagnostic[]
} {
  const report = parseLayers([{ name, source }])
  return {
    output: preserveStringify(report.layers[0]),
    diagnostics: report.diagnostics
  }
}

/** Render diagnostics in a stable, greppable `file:line:col code message` form. */
export function formatDiagnostic(diagnostic: LayerDiagnostic): string {
  const location =
    diagnostic.line == null
      ? `${diagnostic.layer}:`
      : `${diagnostic.layer}:${diagnostic.line}:${diagnostic.col ?? 1}:`
  return `${location} ${diagnostic.code}: ${diagnostic.message}`
}
