import { Extension } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'

export const OrderedListEditing = Extension.create({
  name: 'orderedListEditing',
  priority: 110,
  addKeyboardShortcuts() {
    const removeEmptyMiddleItem = () => {
      const { state, view } = this.editor
      const { $from, empty } = state.selection
      if (!empty || $from.depth < 3 || $from.parent.content.size > 0) return false
      const itemDepth = $from.depth - 1
      const listDepth = itemDepth - 1
      const item = $from.node(itemDepth)
      const list = $from.node(listDepth)
      const index = $from.index(listDepth)
      if (item.type.name !== 'listItem' || item.childCount !== 1 || list.type.name !== 'orderedList'
        || index === 0 || index === list.childCount - 1) return false
      const start = $from.before(itemDepth)
      const tr = state.tr.delete(start, start + item.nodeSize)
      tr.setSelection(TextSelection.near(tr.doc.resolve(start), 1))
      view.dispatch(tr.scrollIntoView())
      return true
    }
    return { Backspace: removeEmptyMiddleItem, Delete: removeEmptyMiddleItem }
  },
})
