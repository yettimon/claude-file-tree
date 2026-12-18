import { atom, read, update } from 'claude-code'
import type { Register, RenderChildren } from 'claude-code'

import type { Change, Filter } from '../types'

// The side pane earlier versions opened: closed on load.
const OLD_PANE = 'file-tree'

// Names never listed: noise, not project files.
const HIDDEN = new Set(['.git', '.DS_Store'])
// Most tree rows one drawing holds; the band scrolls past its own height.
const MAX_ROWS = 800
// Most lines the preview draws in the band; Copy takes the whole file.
const PREVIEW_LINES = 400
// Most bytes one read takes (the engine's own cap is 4 MiB).
const READ_BYTES = 4 * 1024 * 1024

const expanded = atom({ plugin: 'file-tree', key: 'expanded' } as const, [], {
  shape: 'expanded-1',
})
const selected = atom(
  { plugin: 'file-tree', key: 'selected' } as const,
  null as string | null,
  { shape: 'selected-1' },
)
// Bumped to redraw after files may have changed.
const tick = atom({ plugin: 'file-tree', key: 'tick' } as const, 0, {
  shape: 'tick-1',
})
// Files Claude wrote this session, for projects without git.
const touched = atom(
  { plugin: 'file-tree', key: 'touched' } as const,
  {} as Record<string, Change>,
  { shape: 'touched-1' },
)
// Tree, or a flat list of changed files by name alone.
const viewAtom = atom({ plugin: 'file-tree', key: 'view' } as const, 'tree' as 'tree' | 'list', {
  shape: 'view-1',
})
// The whole band folded to its one summary line.
const isMinimized = atom({ plugin: 'file-tree', key: 'isMinimized' } as const, false, {
  shape: 'is-minimized-1',
})
const filterAtom = atom({ plugin: 'file-tree', key: 'filter' } as const, 'all' as Filter, {
  shape: 'filter-1',
})

// Colors as editors use them: green added, amber modified, red deleted, blue renamed.
const COLOR: Record<Change, string> = {
  A: 'success',
  M: 'warning',
  D: 'error',
  R: 'suggestion',
}
const WORD: Record<Change, string> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
}

type Row = { path: string; name: string; depth: number; isDir: boolean; isGone: boolean }

const join = (dir: string, name: string) =>
  dir.endsWith('/') ? dir + name : `${dir}/${name}`

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/'))

const relative = (root: string, path: string) =>
  path.startsWith(root + '/') ? path.slice(root.length + 1) : path

const isBinary = (text: string) => text.slice(0, 8000).includes('\u0000')



// `git status --porcelain=v1 -z` entries: "XY path", a rename followed by its old path.
const parseStatus = (top: string, out: string) => {
  const changes = new Map<string, Change>()
  const parts = out.split('\u0000')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? ''
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const path = join(top, entry.slice(3))
    if (xy.includes('R') || xy.includes('C')) i += 1
    const change: Change =
      xy === '??' || xy.includes('A')
        ? 'A'
        : xy.includes('D')
          ? 'D'
          : xy.includes('R')
            ? 'R'
            : 'M'
    changes.set(path, change)
  }
  return changes
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'files',
      description: 'Open or minimize the project tree above the message box',
    })
    void $.ui.close({ id: OLD_PANE }).catch(() => undefined)

    return next(e)
  })

  on('command.run', { command: 'files' }, async $ => {
    await update($, isMinimized, v => !v)
    await update($, tick, n => n + 1)

    return { text: (await read($, isMinimized)) ? 'Project tree minimized.' : 'Project tree opened.' }
  })

  // Note what Claude writes, then redraw.
  on('tool.call', async ($, e, next) => {
    let path: string | undefined
    let change: Change = 'M'
    if (e.tool === 'Write') {
      path = e.file_path
      change = (await $.fs.exists(e.file_path).catch(() => true)) ? 'M' : 'A'
    } else if (e.tool === 'Edit') {
      path = e.file_path
    } else if (e.tool === 'NotebookEdit') {
      path = e.notebook_path
    }
    const ran = await next(e)
    if (path !== undefined) {
      const at = path
      await update($, touched, all => ({ ...all, [at]: all[at] === 'A' ? 'A' : change }))
    }
    if (path !== undefined || e.tool === 'Bash') await update($, tick, n => n + 1)

    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const { Box, Text, Button, Code } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    await read($, tick)
    const root = await $.session.root()
    const file = await read($, selected)

    const copy = async (text: string, surface: typeof e.surface, what: string) => {
      const done = await $.ui.copy({ text, surface })
      $.ui.toast(done.isCopied ? `Copied ${what}` : `Copy failed: ${done.reason}`)
    }
    // A press target drawn as its own Box, no button chrome: lines up with text.
    const pressable = (
      key: string,
      onPress: (press: { surface: typeof e.surface }) => unknown,
      children: RenderChildren,
    ) => (
      <Button key={key} plain onPress={press => void onPress(press)}>
        <Box flexDirection="row" alignItems="center" gap="xs" paddingX={isTerminal ? 0 : "xs"}>
          {children}
        </Box>
      </Button>
    )

    // ---- What changed: git when the project is a repository, else Claude's writes.
    let changes = new Map<string, Change>()
    let isRepo = false
    try {
      const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: root })
      if (top.exitCode === 0) {
        const status = await $.process.run(
          ['git', 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
          { cwd: root },
        )
        if (status.exitCode === 0) {
          isRepo = true
          changes = parseStatus(top.stdout.trim(), status.stdout)
        }
      }
    } catch {
      isRepo = false
    }
    if (!isRepo) changes = new Map(Object.entries(await read($, touched)))

    // A folder takes the color of what changed inside it: amber for any
    // modification or deletion, else green for additions only.
    const folders = new Map<string, Change>()
    for (const [path, change] of changes) {
      for (let dir = parentOf(path); dir.length > root.length; dir = parentOf(dir)) {
        const had = folders.get(dir)
        folders.set(dir, had === 'M' || change !== 'A' ? 'M' : 'A')
      }
    }
    const counts = { A: 0, M: 0, D: 0, R: 0 }
    for (const change of changes.values()) counts[change] += 1

    const summary = (['M', 'A', 'D', 'R'] as const)
      .filter(change => counts[change] > 0)
      .map(change => (
        <Box flexDirection="row" alignItems="center" gap="xs">
          <Text color={COLOR[change]} size="footnote">
            •
          </Text>
          <Text dimColor size="footnote">
            {counts[change]} {WORD[change]}
          </Text>
        </Box>
      ))
    const name = root.split('/').pop() || root
    if (await read($, isMinimized)) {
      return (
        <Box flexDirection="row" alignItems="center" gap="lg">
          {pressable('expand', () => update($, isMinimized, () => false), [
            <Text dimColor size="footnote">
              ▸
            </Text>,
            <Text>{name}</Text>,
          ])}
          {summary.length > 0 ? summary : <Text dimColor size="footnote">No changes</Text>}
        </Box>
      )
    }
    const minimize = pressable('minimize', () => update($, isMinimized, () => true), <Text dimColor>Minimize</Text>)

    // ---- Preview of one file, in place of the tree.
    if (file !== null) {
      const rel = relative(root, file)
      const change = changes.get(file)
      let body = ''
      let note = ''
      let canCopy = true
      try {
        const { size } = await $.fs.stat(file)
        const text = await $.fs.read(file, { length: Math.min(size, READ_BYTES) })
        if (isBinary(text)) {
          note = `Binary file, ${size} bytes. No preview.`
          canCopy = false
        } else {
          const lines = text.split('\n')
          body = lines.slice(0, PREVIEW_LINES).join('\n')
          if (lines.length > PREVIEW_LINES)
            note = `Showing ${PREVIEW_LINES} of ${lines.length} lines. Copy takes the whole file.`
        }
      } catch (err) {
        note = `Can't read this file: ${String(err)}`
        canCopy = false
      }

      return (
        <Box flexDirection="column" gap="sm">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
            <Box flexDirection="row" alignItems="center" gap="sm">
              {pressable('back', () => update($, selected, () => null), <Text dimColor>← Files</Text>)}
              <Text color={change !== undefined ? COLOR[change] : undefined} wrap="truncate-start">
                {rel}
              </Text>
              {change !== undefined && (
                <Text color={COLOR[change]} size="footnote">
                  {WORD[change]}
                </Text>
              )}
            </Box>
            <Box flexDirection="row" gap="md">
              {canCopy &&
                pressable(
                  'copy-contents',
                  async press => {
                    const all = await $.fs.read(file, { length: READ_BYTES })
                    await copy(all, press.surface, 'contents')
                  },
                  <Text color="suggestion">Copy</Text>,
                )}
              {pressable('copy-path', press => copy(file, press.surface, 'path'), <Text color="suggestion">Copy path</Text>)}
              {minimize}
            </Box>
          </Box>
          {note !== '' && (
            <Text dimColor size="footnote">
              {note}
            </Text>
          )}
          {body !== '' && <Code source={body} path={file} startLine={1} />}
        </Box>
      )
    }

    const filter = await read($, filterAtom)
    const isFiltered = filter !== 'all'
    const matches = (change: Change | undefined) =>
      change !== undefined && (filter === 'all' || filter === 'changed' || filter === change)

    // Folders holding a match: shown, and open, while a filter is on.
    const matchDirs = new Set<string>()
    for (const [path, change] of changes) {
      if (!matches(change)) continue
      for (let dir = parentOf(path); dir.length > root.length; dir = parentOf(dir)) matchDirs.add(dir)
    }

    // Under a filter folders start open and the list holds the ones shut;
    // without one it holds the ones open. Each view keeps its own list.
    const toggled = new Set(await read($, expanded))
    const listKey = (path: string) => (isFiltered ? `f:${path}` : path)
    const isOpen = (path: string) => (isFiltered ? !toggled.has(listKey(path)) : toggled.has(path))
    const toggle = (path: string) =>
      update($, expanded, list => {
        const key = listKey(path)
        return list.includes(key) ? list.filter(p => p !== key) : [...list, key]
      })
    const collapseAll = () =>
      update($, expanded, list =>
        isFiltered
          ? [...list.filter(p => !p.startsWith('f:')), ...[...matchDirs].map(d => `f:${d}`)]
          : list.filter(p => p.startsWith('f:')),
      )

    const view = await read($, viewAtom)
    const reset = (fn: () => Promise<unknown>) => fn

    // ---- Header: project and controls, then the filters with their counts.
    const total = changes.size
    const chips: { id: Filter; label: string; count: number; color?: string }[] = [
      { id: 'all', label: 'All files', count: -1 },
      { id: 'changed', label: 'Changed', count: total },
      { id: 'M', label: 'Modified', count: counts.M, color: COLOR.M },
      { id: 'A', label: 'Added', count: counts.A, color: COLOR.A },
      { id: 'D', label: 'Deleted', count: counts.D, color: COLOR.D },
      { id: 'R', label: 'Renamed', count: counts.R, color: COLOR.R },
    ]
    const header = (
      <Box flexDirection="column" gap="sm">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
          {pressable('minimize-title', () => update($, isMinimized, () => true), [
            <Text dimColor size="footnote">
              ▾
            </Text>,
            <Text>{name}</Text>,
          ])}
          <Box flexDirection="row" gap="md" alignItems="center">
            {pressable('collapse', reset(collapseAll), <Text dimColor>Collapse</Text>)}
            {pressable('copy-root', press => copy(root, press.surface, 'path'), <Text dimColor>Copy path</Text>)}
            {minimize}
          </Box>
        </Box>
        <Box flexDirection="row" gap="sm" flexWrap="wrap" alignItems="center">
          {chips
            .filter(chip => chip.count !== 0 || chip.id === filter || chip.id === 'changed')
            .map(chip =>
              pressable(`filter:${chip.id}`, reset(() => update($, filterAtom, () => chip.id)), [
                chip.color !== undefined && (
                  <Text color={chip.color} size="footnote">
                    •
                  </Text>
                ),
                <Text dimColor={chip.id !== filter} weight={chip.id === filter ? 'medium' : 'regular'} size="footnote">
                  {chip.count >= 0 ? `${chip.label} ${chip.count}` : chip.label}
                </Text>,
              ]),
            )}
          <Text dimColor size="footnote">
            ·
          </Text>
          {(['tree', 'list'] as const).map(one =>
            pressable(
              `view:${one}`,
              reset(() => update($, viewAtom, () => one)),
              <Text dimColor={one !== view} weight={one === view ? 'medium' : 'regular'} size="footnote">
                {one === 'tree' ? 'Tree' : 'List'}
              </Text>,
            ),
          )}
          {!isRepo && (
            <Text dimColor size="footnote">
              No git: changes are the files Claude wrote
            </Text>
          )}
        </Box>
      </Box>
    )

    // A file's row: name and change letter, and at the right a copy mark that
    // copies the path from the project root (shown under the pointer only,
    // always on the terminal, which has no pointer hover).
    const fileRow = (one: Row, index: number, change: Change | undefined, isInTree = true, hint?: string) => {
      const rel = relative(root, one.path)
      const copyMark = pressable(
        `copy:${one.path}`,
        async press => {
          if (one.isGone) return $.ui.toast('This file was deleted.')
          try {
            const text = await $.fs.read(one.path, { length: READ_BYTES })
            if (isBinary(text)) return $.ui.toast(`${one.name} is a binary file.`)
            await copy(text, press.surface, `contents of ${one.name}`)
          } catch (err) {
            $.ui.toast(`Can't read ${one.name}: ${String(err)}`)
          }
        },
        <Text dimColor size="footnote">
          ⧉
        </Text>,
      )
      const pathMark = pressable(
        `path:${one.path}`,
        press => copy(rel, press.surface, rel),
        <Text dimColor size="footnote" weight="bold">
          {'//..'}
        </Text>,
      )
      return (
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" flexGrow={1}>
          {pressable(
            one.path,
            () => (one.isGone ? $.ui.toast('This file was deleted.') : update($, selected, () => one.path)),
            [
              isInTree && (
                <Text dimColor size="footnote">
                  {'\u2002'}
                </Text>
              ),
              <Text
                color={change !== undefined ? COLOR[change] : undefined}
                dimColor={change === undefined}
                strikethrough={one.isGone}
                wrap="truncate-end"
              >
                {one.name}
              </Text>,
              change !== undefined && (
                <Text color={COLOR[change]} size="footnote">
                  {change}
                </Text>
              ),
              hint !== undefined && (
                <Text dimColor size="footnote" wrap="truncate-start">
                  {hint}
                </Text>
              ),
            ],
          )}
          <Box flexDirection="row" alignItems="center" gap="sm">
            {copyMark}
            {pathMark}
          </Box>
        </Box>
      )
    }

    // ---- The rows: a flat list of changed files, or the tree.
    const items: RenderChildren[] = []
    let empty = ''
    let isCut = false

    if (view === 'list') {
      // The changed files matching the filter ("All files" takes every change),
      // by name alone; a name two of them share gets its folder, dim.
      const picked = [...changes.entries()]
        .filter(([, change]) => filter === 'all' || matches(change))
        .map(([path, change]) => ({ path, change, name: path.slice(path.lastIndexOf('/') + 1) }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
      const seen = new Map<string, number>()
      for (const one of picked) seen.set(one.name, (seen.get(one.name) ?? 0) + 1)
      empty = isFiltered ? 'Nothing matches this filter.' : 'Nothing changed.'
      picked.forEach((one, index) =>
        items.push(
          fileRow(
            { path: one.path, name: one.name, depth: 0, isDir: false, isGone: one.change === 'D' },
            index,
            one.change,
            false,
            (seen.get(one.name) ?? 0) > 1 ? relative(root, parentOf(one.path)).split('/').pop() : undefined,
          ),
        ),
      )
    } else {
      // Folders first, then files, each sorted by name; deleted files kept in
      // place, struck through. A filter prunes it to its matches.
      const rows: Row[] = []
      const walk = async (dir: string, depth: number) => {
        let entries: { name: string; isDir: boolean; isGone: boolean }[] = []
        try {
          entries = (await $.fs.list(dir))
            .filter(one => !HIDDEN.has(one.name))
            .map(one => ({ name: one.name, isDir: one.kind === 'dir', isGone: false }))
        } catch {
          entries = []
        }
        for (const [path, change] of changes) {
          if (change === 'D' && parentOf(path) === dir) {
            entries.push({ name: path.slice(dir.length + 1), isDir: false, isGone: true })
          }
        }
        if (isFiltered) {
          entries = entries.filter(one => {
            const path = join(dir, one.name)
            return one.isDir ? matchDirs.has(path) : matches(changes.get(path))
          })
        }
        entries.sort((a, b) =>
          a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name),
        )
        for (const one of entries) {
          if (rows.length >= MAX_ROWS) {
            isCut = true
            return
          }
          const path = join(dir, one.name)
          rows.push({ path, name: one.name, depth, isDir: one.isDir, isGone: one.isGone })
          if (one.isDir && isOpen(path)) await walk(path, depth + 1)
        }
      }
      await walk(root, 0)
      empty = isFiltered ? 'Nothing matches this filter.' : 'This folder is empty.'
      rows.forEach((one, index) => {
        const change = one.isDir ? folders.get(one.path) : changes.get(one.path)
        items.push(
          <Box paddingLeft={one.depth * 2}>
            {one.isDir
              ? pressable(one.path, () => toggle(one.path), [
                  <Text dimColor size="footnote">
                    {isOpen(one.path) ? '▾' : '▸'}
                  </Text>,
                  <Text color={change !== undefined ? COLOR[change] : undefined}>{one.name}</Text>,
                  change !== undefined && (
                    <Text color={COLOR[change]} size="footnote">
                      •
                    </Text>
                  ),
                ])
              : fileRow(one, index, change)}
          </Box>,
        )
      })
    }

    const count = items.length

    return (
      <Box flexDirection="column" gap="sm">
        {header}
        {count === 0 && <Text dimColor>{empty}</Text>}
        {count > 0 && (
          <Box flexDirection="column" gap="sm">
            {items}
          </Box>
        )}
        {isCut && (
          <Text dimColor size="footnote">
            More than {MAX_ROWS} rows. Collapse a folder to see the rest.
          </Text>
        )}
      </Box>
    )
  })
}
