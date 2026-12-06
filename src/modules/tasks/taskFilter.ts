import type { Priority, Task } from '@/db/db'

export interface TaskFilterOptions {
  query?: string
  priority?: 'all' | Priority
  tag?: string
  onlyWithDoc?: boolean
}

export function filterTasks(tasks: readonly Task[], opts: TaskFilterOptions): Task[] {
  const kw = (opts.query ?? '').trim().toLowerCase()
  const prio = opts.priority ?? 'all'
  const tag = (opts.tag ?? '').trim()
  const onlyWithDoc = Boolean(opts.onlyWithDoc)

  if (!kw && prio === 'all' && !tag && !onlyWithDoc) return [...tasks]

  return tasks.filter((t) => {
    if (prio !== 'all' && t.priority !== prio) return false
    if (tag && !t.tags.includes(tag)) return false
    if (onlyWithDoc && !t.docRef && !t.folderId) return false
    if (kw) {
      const hay = `${t.title}\n${t.notes ?? ''}\n${t.tags.join(' ')}\n${(t.subtasks ?? []).map((s) => s.title).join(' ')}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
}
