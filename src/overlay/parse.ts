import { Composer } from '../compose/composer.ts'
import type { Document } from '../doc/Document.ts'
import type { YAMLError } from '../errors.ts'
import { LineCounter } from '../parse/line-counter.ts'
import { Parser } from '../parse/parser.ts'
import type { Token } from '../parse/cst.ts'
import type {
  LayerDiagnostic,
  LayerInput,
  LayerReport,
  ParsedLayer
} from './types.ts'

export interface ParseLayersOptions {
  /**
   * Enable YAML 1.1 `<<` merge keys. Defaults to `true` so that merge keys,
   * anchors and aliases are all accepted rather than reported as errors.
   */
  merge?: boolean
}

/**
 * Parse every layer with source tokens and a line counter retained, and
 * collect one {@link LayerDiagnostic} per parse error or warning.
 *
 * Nothing is swallowed: a malformed value (including a stray trailing colon
 * such as `key: value:`) and every duplicate key occurrence is reported with
 * its originating layer name and a 1-based line number.
 */
export function parseLayers(
  inputs: readonly LayerInput[],
  options: ParseLayersOptions = {}
): LayerReport {
  const { merge = true } = options
  const layers: ParsedLayer[] = []
  const diagnostics: LayerDiagnostic[] = []

  for (const input of inputs) {
    const lineCounter = new LineCounter()
    const parser = new Parser(lineCounter.addNewLine)
    const composer = new Composer({
      keepSourceTokens: true,
      lineCounter,
      merge
    })

    const cst: Token[] = []
    for (const token of parser.parse(input.source)) {
      cst.push(token)
      composer.next(token)
    }

    const docs: Document[] = []
    for (const doc of composer.end(false)) docs.push(doc)
    if (docs.length > 1) {
      diagnostics.push({
        layer: input.name,
        severity: 'error',
        code: 'MULTIPLE_DOCS',
        message:
          'Layer contains multiple YAML documents; exactly one is expected',
        line: null,
        col: null
      })
    }

    const doc = docs[0] ?? composer.end(true)[0]
    const cstDocument =
      cst.find((token): token is Extract<Token, { type: 'document' }> =>
        token.type === 'document'
      ) ?? null
    for (const error of doc.errors)
      diagnostics.push(toDiagnostic(input.name, error, lineCounter, 'error'))
    for (const warning of doc.warnings)
      diagnostics.push(toDiagnostic(input.name, warning, lineCounter, 'warning'))

    layers.push({
      name: input.name,
      source: input.source,
      doc,
      lineCounter,
      cst,
      cstDocument
    })
  }

  return {
    layers,
    diagnostics,
    hasErrors: diagnostics.some(d => d.severity === 'error')
  }
}

function toDiagnostic(
  layer: string,
  error: YAMLError,
  lineCounter: LineCounter,
  severity: LayerDiagnostic['severity']
): LayerDiagnostic {
  let line: number | null = null
  let col: number | null = null
  const pos = Number.isFinite(error.pos?.[0]) ? error.pos[0] : -1
  if (pos >= 0) {
    const lp = lineCounter.linePos(pos)
    if (lp.line > 0) {
      line = lp.line
      col = lp.col
    }
  }
  return {
    layer,
    severity,
    code: error.code,
    message: error.message,
    line,
    col
  }
}
