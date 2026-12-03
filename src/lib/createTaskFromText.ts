import { addTask, type NewTaskInput } from '@/db/tasks'
import { inferTier, parseQuickAdd } from '@/lib/nlp'

type TaskSourceOptions = Pick<NewTaskInput, 'tier' | 'notes' | 'tags' | 'docRef'>

export function taskInputFromText(text: string, options: TaskSourceOptions): NewTaskInput {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const headline = lines[0] ?? ''
  if (/^(?:https?:\/\/|mailto:|tel:|wifi:)/i.test(headline)) {
    return { ...options, title: headline, notes: options.notes ?? (lines.length > 1 ? text.trim() : undefined) }
  }
  const parsedLines = lines.map(line => parseQuickAdd(line))
  const first = parsedLines[0] ?? parseQuickAdd('')
  const deadlineIndex = lines.findIndex((line, index) => /截止|最迟|(?:报名|提交)时间/.test(line)
    && Boolean(parsedLines[index]?.due))
  const deadline = parsedLines[deadlineIndex]
  const appointment = parsedLines.find((line, index) => index !== deadlineIndex && line.due && line.dueTime && !line.repeat)
  const schedule = deadline ?? parsedLines.find(line => line.due || line.repeat) ?? first
  const startAt = parsedLines.find(line => line.startAt != null)?.startAt
    ?? (deadline && appointment?.due && appointment.dueTime ? new Date(`${appointment.due}T${appointment.dueTime}`).getTime() : undefined)
  return {
    ...options,
    title: first.title,
    notes: options.notes ?? (lines.length > 1 ? text.trim() : undefined),
    tier: inferTier(schedule, options.tier),
    due: schedule.due,
    dueTime: schedule.dueTime,
    startAt,
    priority: first.priority,
    tags: [...new Set([...(options.tags ?? []), ...first.tags])],
    repeat: schedule.repeat,
    repeatDays: schedule.repeatDays,
    repeatMonthDay: schedule.repeatMonthDay,
    repeatCount: schedule.repeatCount,
    repeatTimes: schedule.repeatTimes,
    estimateMinutes: first.estimateMinutes,
  }
}

export function createTaskFromText(text: string, options: TaskSourceOptions) {
  return addTask(taskInputFromText(text, options))
}
