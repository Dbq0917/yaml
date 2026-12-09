/**
 * Layered configuration merging.
 *
 * Layers are applied in input order, so later layers win. Plain objects are
 * merged key by key at every depth rather than replaced wholesale, while
 * arrays are handled according to a selectable {@link ArrayMergeStrategy}.
 * Every output value may optionally carry a parallel "source" tree describing
 * which layer it came from.
 *
 * The functions here operate on plain JavaScript values, so the existing
 * single-document `parse` usage is untouched; parsed documents can simply be
 * passed in as layers.
 *
 * @module
 */

const layerBrand: unique symbol = Symbol('yaml.merge.layer')

/** Identifier of one of the layers fed into a merge. */
export type Label = string | number

/** Path from the root to a value, using object keys and array indices. */
export type MergePath = readonly (string | number)[]

/**
 * How to combine two arrays found at the same path.
 *
 * - `'replace'` (the default): the incoming array replaces the previous one.
 * - `'append'`: the incoming entries are appended after the previous ones.
 * - A function: receives both arrays and the current path, and returns the
 *   merged array.
 */
export type ArrayMergeStrategy =
  | 'replace'
  | 'append'
  | ((previous: unknown[], incoming: unknown[], path: MergePath) => unknown[])

/** Options for {@link mergeLayers} and {@link mergeValues}. */
export interface MergeOptions {
  /**
   * Selects how arrays at the same path are combined. Per-path decisions can
   * be made inside the function form by inspecting its `path` argument.
   * Defaults to `'replace'`.
   */
  arrayStrategy?: ArrayMergeStrategy

  /**
   * Build a parallel source tree recording the {@link Label} of the layer that
   * supplied each output value. When `false`, `MergeResult.sources` is `null`
   * and no provenance bookkeeping is performed. Defaults to `true`.
   */
  trackSources?: boolean
}

/**
 * One input layer. Wrap a value with {@link withLabel} to bind a label to it
 * for provenance; bare values are accepted as unlabelled layers as well.
 */
export interface MergeLayer<T = unknown> {
  [layerBrand]: true
  label: Label | undefined
  value: T
}

/**
 * Parallel tree describing the provenance of each output value. Object and
 * array nodes mirror the shape of the merged value, while leaf entries hold
 * the label of the layer that supplied that value (or `undefined` for
 * unlabelled layers).
 */
export type SourceNode =
  Label | undefined | SourceNode[] | { [key: string]: SourceNode }

/** Return value of {@link mergeLayers}. */
export interface MergeResult<T = unknown> {
  /** The merged value. Never references any of the input layer values. */
  value: T

  /**
   * The source tree when source tracking is enabled, otherwise `null`. Index
   * it with the same keys and indices used on {@link MergeResult.value}.
   */
  sources: SourceNode | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Assign without allowing `__proto__` to mutate the prototype chain. Other
 * keys, including `constructor` and `prototype`, are data keys like any other.
 */
function setSafe(target: Record<string, unknown>, key: string, value: unknown) {
  if (key === '__proto__')
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true
    })
  else target[key] = value
}

/** Bind a {@link Label} to a layer value for provenance tracking. */
export function withLabel<T>(
  label: Label | undefined,
  value: T
): MergeLayer<T> {
  return { [layerBrand]: true, label, value }
}

function readLayer(layer: unknown): {
  label: Label | undefined
  value: unknown
} {
  if (layer !== null && typeof layer === 'object' && layerBrand in layer) {
    const labelled = layer as MergeLayer
    return { label: labelled.label, value: labelled.value }
  }
  return { label: undefined, value: layer }
}

interface BuildFrame {
  source: unknown
  target: Record<string, unknown> | unknown[]
  sourceNode: Record<string, SourceNode> | SourceNode[]
  path: (string | number)[]
}

/**
 * Deep-copy a value into fresh containers and build its source tree. Plain
 * objects and arrays are cloned; every other value is copied by reference,
 * which is safe because later merges replace such leaves rather than mutate
 * them.
 */
function seedLayer(
  rootValue: unknown,
  label: Label | undefined,
  trackSources: boolean
): { value: unknown; sources: SourceNode | null } {
  const rootIsContainer = isPlainObject(rootValue) || Array.isArray(rootValue)
  if (!rootIsContainer)
    return { value: rootValue, sources: trackSources ? label : null }

  const target: Record<string, unknown> | unknown[] = Array.isArray(rootValue)
    ? []
    : {}
  const sourceNode: Record<string, SourceNode> | SourceNode[] = Array.isArray(
    rootValue
  )
    ? []
    : {}
  const stack: BuildFrame[] = [
    { source: rootValue, target, sourceNode, path: [] }
  ]

  while (stack.length > 0) {
    const frame = stack.pop() as BuildFrame
    const { source, target, sourceNode, path } = frame

    if (Array.isArray(source)) {
      const targetArray = target as unknown[]
      const sourceArray = sourceNode as SourceNode[]
      for (let index = 0; index < source.length; ++index) {
        const entry = source[index]
        if (isPlainObject(entry) || Array.isArray(entry)) {
          const child: Record<string, unknown> | unknown[] = Array.isArray(
            entry
          )
            ? []
            : {}
          const childSource: Record<string, SourceNode> | SourceNode[] =
            Array.isArray(entry) ? [] : {}
          targetArray.push(child)
          sourceArray.push(childSource)
          stack.push({
            source: entry,
            target: child,
            sourceNode: childSource,
            path: path.concat(index)
          })
        } else {
          targetArray.push(entry)
          sourceArray.push(label)
        }
      }
    } else {
      const record = source as Record<string, unknown>
      const targetRecord = target as Record<string, unknown>
      const sourceRecord = sourceNode as Record<string, SourceNode>
      for (const key of Object.keys(record)) {
        const entry = record[key]
        if (isPlainObject(entry) || Array.isArray(entry)) {
          const child: Record<string, unknown> | unknown[] = Array.isArray(
            entry
          )
            ? []
            : {}
          const childSource: Record<string, SourceNode> | SourceNode[] =
            Array.isArray(entry) ? [] : {}
          setSafe(targetRecord, key, child)
          sourceRecord[key] = childSource
          stack.push({
            source: entry,
            target: child,
            sourceNode: childSource,
            path: path.concat(key)
          })
        } else {
          setSafe(targetRecord, key, entry)
          sourceRecord[key] = label
        }
      }
    }
  }

  return { value: target, sources: trackSources ? sourceNode : null }
}

interface MergeFrame {
  target: Record<string, unknown>
  incoming: Record<string, unknown>
  targetSources: Record<string, SourceNode>
  path: (string | number)[]
}

/**
 * Merge an array into the target object and reconcile its source tree.
 * Entries retained from the previous array keep their provenance; entries
 * introduced by the incoming layer are deep-copied and attributed to its
 * label. The target key is replaced in place.
 */
function mergeArray(
  target: Record<string, unknown>,
  key: string,
  incoming: unknown[],
  label: Label | undefined,
  targetSources: Record<string, SourceNode>,
  trackSources: boolean,
  strategy: ArrayMergeStrategy,
  path: MergePath
) {
  const previous = target[key]
  const previousArray = Array.isArray(previous) ? previous : []

  let merged: unknown[]
  if (typeof strategy === 'function') {
    const result = strategy(previousArray, incoming, path)
    merged = Array.isArray(result) ? result : []
  } else if (strategy === 'append' && Array.isArray(previous)) {
    merged = previousArray.concat(incoming)
  } else {
    merged = incoming.slice()
  }

  const previousSources = trackSources ? targetSources[key] : undefined
  const previousSourceArray = Array.isArray(previousSources)
    ? previousSources
    : []
  const retained = new Map<unknown, SourceNode>()
  if (trackSources && typeof strategy === 'function') {
    for (let index = 0; index < previousArray.length; ++index) {
      const entry = previousArray[index]
      retained.set(entry, previousSourceArray[index])
    }
  }

  const values: unknown[] = []
  const sources: SourceNode[] = []
  for (let index = 0; index < merged.length; ++index) {
    const entry = merged[index]

    if (
      strategy === 'append' &&
      Array.isArray(previous) &&
      index < previousArray.length
    ) {
      values.push(entry)
      if (trackSources) sources.push(previousSourceArray[index])
      continue
    }

    if (typeof strategy === 'function' && retained.has(entry)) {
      values.push(entry)
      if (trackSources) sources.push(retained.get(entry))
      continue
    }

    const seed = seedLayer(entry, label, trackSources)
    values.push(seed.value)
    if (trackSources) sources.push(seed.sources as SourceNode)
  }

  setSafe(target, key, values)
  if (trackSources) targetSources[key] = sources
}

/**
 * Merge any number of configuration layers into one value.
 *
 * Layers are applied in input order, so later layers win. Plain objects are
 * merged field by field at every depth; non-plain values (scalars, `null`,
 * arrays and class instances) replace the previous value, with arrays routed
 * through the configured {@link ArrayMergeStrategy}. Input values are never
 * mutated.
 *
 * Layer entries may be bare values or values wrapped with {@link withLabel}.
 * Returns the merged value together with an optional source tree.
 */
export function mergeLayers(
  layers: Iterable<unknown>,
  options: MergeOptions = {}
): MergeResult {
  const arrayStrategy: ArrayMergeStrategy = options.arrayStrategy ?? 'replace'
  const trackSources: boolean = options.trackSources !== false

  let rootValue: unknown = undefined
  let rootSources: SourceNode | null = trackSources ? undefined : null
  let hasLayer = false
  const stack: MergeFrame[] = []

  const applyLayer = (rawLayer: unknown) => {
    const { label, value } = readLayer(rawLayer)

    if (!hasLayer) {
      const seed = seedLayer(value, label, trackSources)
      rootValue = seed.value
      rootSources = seed.sources
      hasLayer = true
      return
    }

    if (!isPlainObject(value) || !isPlainObject(rootValue)) {
      const seed = seedLayer(value, label, trackSources)
      rootValue = seed.value
      rootSources = seed.sources
      stack.length = 0
      return
    }

    stack.push({
      target: rootValue,
      incoming: value,
      targetSources: (rootSources ?? {}) as Record<string, SourceNode>,
      path: []
    })

    while (stack.length > 0) {
      const frame = stack.pop() as MergeFrame
      const { target, incoming, targetSources, path } = frame

      for (const key of Object.keys(incoming)) {
        const entry = incoming[key]
        const nextPath = path.concat(key)

        if (Array.isArray(entry)) {
          mergeArray(
            target,
            key,
            entry,
            label,
            targetSources,
            trackSources,
            arrayStrategy,
            nextPath
          )
        } else if (isPlainObject(entry)) {
          const existing = target[key]
          if (isPlainObject(existing)) {
            stack.push({
              target: existing,
              incoming: entry,
              targetSources: (trackSources ? targetSources[key] : {}) as Record<
                string,
                SourceNode
              >,
              path: nextPath
            })
          } else {
            const seed = seedLayer(entry, label, trackSources)
            setSafe(target, key, seed.value)
            if (trackSources) targetSources[key] = seed.sources as SourceNode
          }
        } else {
          setSafe(target, key, entry)
          if (trackSources) targetSources[key] = label
        }
      }
    }
  }

  for (const layer of layers) applyLayer(layer)

  if (!hasLayer) return { value: undefined, sources: null }
  return { value: rootValue, sources: rootSources }
}

/**
 * Look up the provenance recorded at a path inside a source tree.
 *
 * Returns the matching {@link SourceNode}, or `undefined` when the path does
 * not exist or no source was recorded.
 */
export function getOrigin(
  sources: SourceNode | null | undefined,
  path: MergePath
): SourceNode | undefined {
  let current: SourceNode | null | undefined = sources
  for (const segment of path) {
    if (current === null || current === undefined) return undefined
    if (typeof current !== 'object') return undefined
    current = (current as Record<string | number, SourceNode>)[segment]
  }
  return current === null ? undefined : current
}

/**
 * Convenience wrapper around {@link mergeLayers} for layers without labels.
 * Returns only the merged value; source tracking is disabled.
 */
export function mergeValues<T>(values: Iterable<unknown>): T {
  const result = mergeLayers(values, { trackSources: false })
  return result.value as T
}
