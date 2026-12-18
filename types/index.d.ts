/** How a path differs: added (or untracked), modified, deleted, renamed. */
export type Change = 'A' | 'M' | 'D' | 'R'

/** Which rows the tree shows: everything, every change, or one kind. */
export type Filter = 'all' | 'changed' | Change

declare module 'claude-code' {
  interface PluginState {
    'file-tree': {
      expanded: Shaped<string[]>
      selected: Shaped<string | null>
      tick: Shaped<number>
      touched: Shaped<Record<string, Change>>
      filter: Shaped<Filter>
      isMinimized: Shaped<boolean>
      view: Shaped<'tree' | 'list'>
    }
  }
}
