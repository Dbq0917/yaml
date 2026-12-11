import type { Directives } from '../doc/directives.ts'
import { Document, type DocValue } from '../doc/Document.ts'
import { Alias } from '../nodes/Alias.ts'
import type {
  DocumentOptions,
  ParseOptions,
  SchemaOptions
} from '../options.ts'
import type * as CST from '../parse/cst.ts'
import { visit } from '../visit.ts'
import {
  type ComposeContext,
  composeEmptyNode,
  composeNode
} from './compose-node.ts'
import type { ComposeErrorHandler } from './composer.ts'
import { resolveEnd } from './resolve-end.ts'
import { resolveProps } from './resolve-props.ts'

export function composeDoc<Value extends DocValue = DocValue>(
  options: ParseOptions & DocumentOptions & SchemaOptions,
  directives: Directives,
  { offset, start, value, end }: CST.Document,
  onError: ComposeErrorHandler
): Document.Parsed<Value> {
  const opts = Object.assign({ _directives: directives }, options)
  const doc = new Document(undefined, opts) as Document.Parsed<Value>
  const ctx: ComposeContext = {
    atKey: false,
    atRoot: true,
    directives: doc.directives,
    hasAlias: false,
    options: doc.options,
    schema: doc.schema
  }
  const props = resolveProps(start, {
    indicator: 'doc-start',
    next: value ?? end?.[0],
    offset,
    onError,
    parentIndent: 0,
    startOnNewline: true
  })
  if (props.found) {
    doc.directives.docStart = true
    if (
      value &&
      (value.type === 'block-map' || value.type === 'block-seq') &&
      !props.hasNewline
    )
      onError(
        props.end,
        'MISSING_CHAR',
        'Block collection cannot start on same line with directives-end marker'
      )
  }
  doc.value = value
    ? (composeNode(ctx, value, props, onError) as Value)
    : (composeEmptyNode(ctx, props.end, start, null, props, onError) as Value)
  Object.defineProperty(doc, 'hasAliases', { value: ctx.hasAlias })

  const contentEnd = doc.value.range![2]
  const re = resolveEnd(end, contentEnd, false, onError)
  if (re.comment) doc.comment = re.comment
  doc.range = [offset, contentEnd, re.offset]
  return doc
}

export function checkAliases(
  value: DocValue,
  onError: ComposeErrorHandler
): void {
  const anchors = new Set<string>()
  visit(value, (_key, node) => {
    if (node instanceof Alias) {
      if (
        node.source !== '' &&
        !node.source.endsWith(':') &&
        !anchors.has(node.source)
      ) {
        const msg = `Unresolved alias (the anchor must be set before the alias): ${node.source}`
        onError(node.range ?? node.srcToken ?? 0, 'UNRESOLVED_ALIAS', msg)
      }
    } else if (node && 'anchor' in node && node.anchor) {
      anchors.add(node.anchor)
    }
  })
}
