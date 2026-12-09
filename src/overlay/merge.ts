import { Alias } from '../nodes/Alias.ts'
import { isCollection } from '../nodes/identity.ts'
import type { Node } from '../nodes/types.ts'
import { Scalar } from '../nodes/Scalar.ts'
import { YAMLMap } from '../nodes/YAMLMap.ts'
import { YAMLSeq } from '../nodes/YAMLSeq.ts'
import { parseLayers } from './parse.ts'
import type {
  LayerInput,
  OverlayResult,
  ParsedLayer,
  ProvenanceEntry,
  ValueOrigin
} from './types.ts'

export interface MergeLayersOptions {
  sequenceStrategy?: 'replace' | 'concat'
}

interface MergeState {
  base: ParsedLayer
  sequenceStrategy: 'replace' | 'concat'
  /** path string -> per-layer origins, in application order */
  history: Map<string, ValueOrigin[]>
}

interface ResolvedNode {
  node: Node
  line: number | null
}

/**
 * Merge a base document with zero or more store-specific overlays.
 *
 * Layers are applied in order; later layers win. Mappings are merged
 * recursively, while sequences are replaced wholesale (or concatenated with
 * `sequenceStrategy: 'concat'`). The returned `provenance` report states, for
 * every output path, which layer supplied the winning value and the full
 * override history.
 *
 * Anchors, aliases and `<<` merge keys are understood in every layer and are
 * never treated as errors: overlay values copied into the result have their
 * aliases resolved against the layer that defined them.
 */
export function mergeLayers(
  inputs: readonly LayerInput[],
  options: MergeLayersOptions = {}
): OverlayResult {
  if (inputs.length === 0) {
    throw new Error('mergeLayers requires at least one layer')
  }

  const report = parseLayers(inputs, { merge: true })
  const diagnostics = report.diagnostics.slice()
  const [base, ...overlays] = report.layers

  const state: MergeState = {
    base,
    sequenceStrategy: options.sequenceStrategy ?? 'replace',
    history: new Map()
  }

  const root = base.doc.value
  if (!(root instanceof YAMLMap)) {
    throw new Error(
      `Base layer "${base.name}" must contain a mapping at the document root`
    )
  }

  recordHistory(state, '', nodeLine(root, base), base)
  seedHistory(root, '', base, state)

  for (const layer of overlays) {
    const overlayRoot = layer.doc.value
    if (!(overlayRoot instanceof YAMLMap)) {
      throw new Error(
        `Overlay layer "${layer.name}" must contain a mapping at the document root`
      )
    }
    mergeMapInto(root, overlayRoot, '', layer, state, [], [
      base,
      ...overlays.slice(0, overlays.indexOf(layer))
    ])
  }

  return {
    doc: base.doc,
    provenance: buildProvenance(state),
    diagnostics,
    baseLayer: base
  }
}

/**
 * Record the base layer as the initial origin of every path it defines, so
 * later overrides append to a history that always starts with the base.
 */
function seedHistory(
  map: YAMLMap,
  path: string,
  layer: ParsedLayer,
  state: MergeState
): void {
  for (const pair of map.pairs()) {
    const childPath =
      path === ''
        ? scalarKeyText(pair.key, layer)
        : `${path}.${scalarKeyText(pair.key, layer)}`
    const value = pair.value
    recordHistory(state, childPath, nodeLine(value, layer), layer)
    if (value instanceof YAMLMap) {
      seedHistory(value, childPath, layer, state)
    } else if (value instanceof YAMLSeq) {
      value.forEach((item, index) => {
        if (item instanceof YAMLMap) {
          seedHistory(item, `${childPath}.${index}`, layer, state)
        }
      })
    }
  }
}

function mergeMapInto(
  target: YAMLMap,
  overlay: YAMLMap,
  path: string,
  layer: ParsedLayer,
  state: MergeState,
  ancestors: readonly YAMLMap[],
  visibleLayers: readonly ParsedLayer[]
): void {
  for (const pair of overlay.pairs()) {
    const keyNode = pair.key
    const overlayValue = pair.value
    const keyText = scalarKeyText(keyNode, layer)
    const childPath = path === '' ? keyText : `${path}.${keyText}`

    if (overlayValue == null) {
      target.set(keyNode.clone(state.base.doc.schema), null)
      invalidateChain(target, ancestors)
      recordHistory(state, childPath, null, layer)
      continue
    }

    const resolved = resolveForBase(
      overlayValue,
      layer,
      state,
      visibleLayers
    )
    const existing = target.get(keyNode)

    if (existing instanceof YAMLMap && resolved.node instanceof YAMLMap) {
      recordHistory(state, childPath, resolved.line, layer)
      mergeMapInto(
        existing,
        resolved.node,
        childPath,
        layer,
        state,
        [...ancestors, target],
        visibleLayers
      )
    } else if (
      state.sequenceStrategy === 'concat' &&
      existing instanceof YAMLSeq &&
      resolved.node instanceof YAMLSeq
    ) {
      for (const item of resolved.node) existing.push(item)
      invalidateChain(existing, ancestors)
      recordHistory(state, childPath, resolved.line, layer)
    } else {
      target.set(keyNode.clone(state.base.doc.schema), resolved.node)
      // `YAMLMap.set` may reuse an existing scalar node via Object.assign,
      // leaving its stale source range in place. Clear it explicitly.
      const written = target.get(keyNode)
      if (written) invalidateRange(written)
      invalidateChain(target, ancestors)
      recordHistory(state, childPath, resolved.line, layer)
    }
  }
}

function invalidateChain(node: Node, ancestors: readonly Node[]): void {
  invalidateRange(node)
  for (const ancestor of ancestors) invalidateRange(ancestor)
}

/**
 * Mark a collection as diverging from its source so the preserving
 * serializer re-renders it instead of slicing the unmodified source.
 * Ranges are only cleared on collections that are actually mutated;
 * untouched sibling subtrees keep their ranges and stay byte-identical.
 */
function invalidateRange(node: Node): void {
  node.range = null
  node.srcToken = undefined
}

/**
 * Deep-copy an overlay node into an unattached node owned by the base
 * document's schema. Aliases are resolved against their defining layer, so
 * references never dangle after the merge. The source line number is captured
 * before ranges are stripped.
 */
function resolveForBase(
  node: Node,
  layer: ParsedLayer,
  state: MergeState,
  visibleLayers: readonly ParsedLayer[]
): ResolvedNode {
  if (node instanceof Alias) {
    let target = node.resolve(layer.doc)
    // Anchors may be defined in an earlier layer (typically the base
    // document), so fall back through the already-applied layers in order.
    if (!target) {
      for (const earlier of visibleLayers) {
        target = node.resolve(earlier.doc)
        if (target) break
      }
    }
    if (!target) {
      throw new Error(
        `Unresolved alias *${node.source} in layer "${layer.name}"`
      )
    }
    const owner =
      visibleLayers.find(earlier => node.resolve(earlier.doc) === target) ??
      layer
    const resolved = resolveForBase(target, owner, state, visibleLayers)
    return { node: resolved.node, line: nodeLine(node, layer) }
  }

  const line = nodeLine(node, layer)
  const clone = node.clone(state.base.doc.schema) as Node
  clone.range = null
  clone.srcToken = undefined
  // Anchors belong to their defining document. Copied values are detached
  // copies, so drop any anchor name to avoid duplicate anchors in the output.
  if (!(clone instanceof Alias)) clone.anchor = undefined
  return { node: clone, line }
}

function scalarKeyText(node: unknown, layer: ParsedLayer): string {
  if (node instanceof Scalar) {
    return node.value === null ? 'null' : String(node.value)
  }
  if (isCollection(node) && node.range) {
    const [start, , end] = node.range
    return layer.source.slice(start, end).replace(/\s+/g, ' ').trim()
  }
  return String(node)
}

function recordHistory(
  state: MergeState,
  path: string,
  line: number | null,
  layer: ParsedLayer
): void {
  const origin: ValueOrigin = { layer: layer.name, line }
  const existing = state.history.get(path)
  if (existing) existing.push(origin)
  else state.history.set(path, [origin])
}

function nodeLine(node: Node | null, layer: ParsedLayer): number | null {
  const start = node?.range?.[0]
  if (start === undefined || start === null) return null
  const pos = layer.lineCounter.linePos(start)
  return pos.line > 0 ? pos.line : null
}

function buildProvenance(state: MergeState): ProvenanceEntry[] {
  const entries: ProvenanceEntry[] = []
  for (const [path, history] of state.history) {
    entries.push({
      path,
      origin: history[history.length - 1],
      history
    })
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return entries
}
