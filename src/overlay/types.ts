import type { Document } from '../doc/Document.ts'
import type {
  Document as CstDocument,
  Token
} from '../parse/cst.ts'
import type { LineCounter } from '../parse/line-counter.ts'

/**
 * A single YAML input layer. Layers are applied in order, so later layers
 * override earlier ones.
 */
export interface LayerInput {
  /** Human-readable identifier used in diagnostics and provenance output. */
  name: string
  /** Raw YAML source text. */
  source: string
}

/** A parsed layer, ready for validation and overlay merging. */
export interface ParsedLayer {
  name: string
  source: string
  doc: Document
  lineCounter: LineCounter
  /** Top-level CST tokens of the layer's YAML stream. */
  cst: Token[]
  /** The CST document token matching `doc`, including leading/trailing tokens. */
  cstDocument: CstDocument | null
}

/** Severity of a diagnostic produced while reading a layer. */
export type DiagnosticSeverity = 'error' | 'warning'

/**
 * A precise, file-scoped problem found while reading a layer.
 *
 * Duplicate keys and malformed values are never swallowed: every occurrence
 * gets its own diagnostic with a 1-based line number.
 */
export interface LayerDiagnostic {
  layer: string
  severity: DiagnosticSeverity
  code: string
  message: string
  /** 1-based line of the offending token, when determinable. */
  line: number | null
  /** 1-based column of the offending token, when determinable. */
  col: number | null
}

/** Where a single output entry ultimately came from. */
export interface ValueOrigin {
  /** Name of the layer that supplied the winning value. */
  layer: string
  /** 1-based line of the value inside that layer. */
  line: number | null
}

/** One entry in the provenance report for a merged document. */
export interface ProvenanceEntry {
  /** Dotted/bracketed path from the document root, e.g. `service.port`. */
  path: string
  /** The layer whose value won. */
  origin: ValueOrigin
  /**
   * Every layer that defined this path, in application order. The last
   * entry equals `origin` and makes "who overrode whom" explicit.
   */
  history: ValueOrigin[]
}

/** Result of parsing and validating a set of layers. */
export interface LayerReport {
  layers: ParsedLayer[]
  diagnostics: LayerDiagnostic[]
  /** Convenience flag: true when at least one diagnostic has severity error. */
  hasErrors: boolean
}

/** Options controlling overlay merging. */
export interface OverlayOptions {
  /**
   * Treat sequences as values that are replaced wholesale (the default).
   * Set to `'concat'` to concatenate overlay sequences after base ones.
   */
  sequenceStrategy?: 'replace' | 'concat'
}

/** The merged document plus a machine-readable provenance report. */
export interface OverlayResult {
  doc: Document
  provenance: ProvenanceEntry[]
  diagnostics: LayerDiagnostic[]
  /** The base layer, whose document now holds the merged AST. */
  baseLayer: ParsedLayer
}
