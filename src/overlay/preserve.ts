import type { Document } from '../doc/Document.ts'
import type { Node, Range } from '../nodes/types.ts'
import { visit } from '../visit.ts'
import {
  createStringifyContext,
  stringify as stringifyNode
} from '../stringify/stringify.ts'
import type { ParsedLayer } from './types.ts'

/**
 * Options for a fidelity-preserving serialization.
 */
export interface PreserveOptions {
  /**
   * Indentation step used for newly generated content. Existing indentation
   * in parsed nodes is always reproduced byte-for-byte from the source.
   */
  indent?: number
}

interface RenderState {
  source: string
  indentStep: string
  doc: Document
  /**
   * Nodes whose subtree must be fully re-rendered because an ancestor
   * diverged from the source. Descendants inside such a subtree never fall
   * back to their stale source slice.
   */
  forceRender: WeakSet<Node>
}

/**
 * Serialize a document back to YAML while keeping parsed content byte-identical.
 *
 * Every node that still carries a source range is reproduced by slicing the
 * original input directly, so comments, blank lines, indentation width, quote
 * and block-scalar styles, flow spacing and key order are all preserved
 * exactly. Only nodes created or rewritten after parsing are rendered through
 * the document's own stringifier, which inherits the surrounding indentation.
 *
 * `doc.toString()` is intentionally not used on its own, because the
 * stringifier normalises e.g. comment spacing and indentation width.
 */
export function preserveStringify(
  layer: ParsedLayer,
  options: PreserveOptions = {}
): string {
  const state: RenderState = {
    source: layer.source,
    indentStep: ' '.repeat(options.indent ?? 2),
    doc: layer.doc,
    forceRender: new WeakSet()
  }
  const value = layer.doc.value
  if (value == null) return layer.source

  const rootRange = (value as Node).range
  const rootStart = rootRange?.[0]
  const rootEnd = rootRange?.[2]

  // Empty/comment-only input parses to a null scalar with no source range.
  // Nothing was derived from a source slice, so return the input verbatim.
  if (rootRange === undefined) return layer.source

  // A merged/rewritten document has its root range cleared. In that case the
  // whole value subtree is re-rendered rather than sliced from the source.
  if (rootRange === null) {
    state.forceRender.add(value)
    return renderNode(value, '', state)
  }

  // Rebuild the whole stream in source order: every byte outside the
  // document's value (leading comments, directives, document markers and
  // trailing content) is reproduced verbatim by slicing the original source.
  const cstDocument = layer.cstDocument
  if (
    !cstDocument?.value ||
    rootStart === undefined ||
    rootEnd === undefined
  ) {
    return renderNode(value, '', state)
  }

  const valueOffset = cstDocument.value.offset
  const before = layer.source.slice(0, valueOffset)
  const after = layer.source.slice(rootEnd)
  if ((value as Node).range == null) state.forceRender.add(value)
  return before + renderNode(value, '', state) + after
}

function sourceSlice(state: RenderState, range: Range | null | undefined): string | null {
  if (range == null) return null
  const [start, , end] = range
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return state.source.slice(start, end)
}

function renderNode(node: Node, indent: string, state: RenderState): string {
  if (node.range != null && !state.forceRender.has(node)) {
    const original = sourceSlice(state, node.range)
    if (original !== null) return original
  }
  return renderWithDocument(node, indent, state)
}

/**
 * Render a node that diverged from the source (or was created after parsing)
 * with the document's own stringifier, so comments, anchors, aliases and
 * collection styles stay consistent.
 */
function renderWithDocument(
  node: Node,
  indent: string,
  state: RenderState
): string {
  const context = createStringifyContext(state.doc, {
    lineWidth: 0,
    indent: state.indentStep.length
  })
  context.indent = indent
  // Every descendant of a re-rendered subtree is itself re-rendered, so its
  // (possibly stale) source range is never consulted.
  visit(node, {
    Node(_key, child) {
      state.forceRender.add(child)
    }
  })
  const rendered = stringifyNode(node, context)
  const spaced = restoreInlineCommentSpacing(rendered, node)
  return restoreFlowPadding(spaced, collectCompactFlow(node, state))
}

/**
 * Collect the exact rendered text of flow collections whose source had no
 * interior padding, e.g. `[a, b]` or `{x: 1}`. The stringifier would render
 * them with padding; the returned set maps the padded form back to compact.
 */
function collectCompactFlow(root: Node, state: RenderState): Map<string, string> {
  const replacements = new Map<string, string>()
  visit(root, {
    Node(_key, node) {
      const token = (node as {
        srcToken?: {
          type?: string
          start?: { source?: string }
          offset?: number
        }
      }).srcToken
      if (token?.type !== 'flow-collection') return
      const opening = token.start?.source
      if (opening !== '[' && opening !== '{') return
      const closing = opening === '[' ? ']' : '}'
      // A compact flow collection has no space immediately inside either
      // delimiter in the original source.
      const { offset: openOffset } = token
      if (openOffset === undefined) return
      const afterOpen = state.source[openOffset + 1]
      const range = (node as { range?: Range }).range
      if (!range || afterOpen === ' ' || afterOpen === '\n') return
      const beforeClose = state.source[range[2] - 2]
      if (beforeClose === ' ' || beforeClose === '\n') return
      const context = createStringifyContext(state.doc, { lineWidth: 0 })
      const text = stringifyNode(node, context)
      if (text.startsWith(`${opening} `) && text.endsWith(` ${closing}`)) {
        replacements.set(text, opening + text.slice(2, -2) + closing)
      }
    }
  })
  return replacements
}

/** Replace padded flow text only for collections that were originally compact. */
function restoreFlowPadding(
  rendered: string,
  replacements: Map<string, string>
): string {
  let output = rendered
  for (const [padded, compact] of replacements) {
    output = output.split(padded).join(compact)
  }
  return output
}

/**
 * The stringifier normalises the gap before an inline comment to one space.
 * Re-apply the original gap recorded in each node's CST source token so that
 * diverging subtrees still reproduce the source comment formatting.
 */
function restoreInlineCommentSpacing(rendered: string, root: Node): string {
  const gaps = collectCommentGaps(root)
  if (gaps.size === 0) return rendered

  return rendered
    .split('\n')
    .map(line => {
      const match = /^(\s*.*?\S)( +)(#.*)$/.exec(line)
      if (!match) return line
      const gap = gaps.get(match[3].slice(1))
      if (gap === undefined) return line
      return `${match[1]}${' '.repeat(gap)}${match[3]}`
    })
    .join('\n')
}

/**
 * Map each comment's raw text (without the leading `#`) to the number of
 * spaces that originally separated it from the preceding content.
 */
function collectCommentGaps(root: Node): Map<string, number> {
  const gaps = new Map<string, number>()
  visit(root, {
    Node(_key, node) {
      const token = (node as { srcToken?: { end?: unknown[] } }).srcToken
      const end = token?.end
      if (!Array.isArray(end)) return
      for (let i = 0; i < end.length; i++) {
        const part = end[i] as { type?: string; source?: string }
        if (part?.type !== 'comment' || typeof part.source !== 'string')
          continue
        const previous = end[i - 1] as
          | { type?: string; source?: string }
          | undefined
        const gap =
          previous?.type === 'space' && typeof previous.source === 'string'
            ? previous.source.length
            : 1
        gaps.set(part.source.slice(1), gap)
      }
    }
  })
  return gaps
}
