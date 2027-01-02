import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Node, NodeProps } from '@xyflow/react'
import { StickyNote, Trash2 } from 'lucide-react'
import { contextLimit, type CanvasNote } from './model'
import { usePreferences } from './preferences'

export type NoteActions = {
  write: (id: string, text: string) => void
  nudge: (id: string, dx: number, dy: number) => void
  remove: (id: string) => void
  focused: () => void
}

export type NoteNode = Node<{ locked: boolean; note: CanvasNote; autoFocus: boolean; actions: NoteActions }, 'note'>

const arrows: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }

export const NoteCard = memo(function NoteCard({ data }: NodeProps<NoteNode>) {
  const { t } = usePreferences()
  const { note, autoFocus, actions } = data
  const [draft, setDraft] = useState(note.text)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const unsaved = useRef<string | null>(null)

  useEffect(() => { setDraft(note.text) }, [note.text])

  function save() {
    const text = unsaved.current
    unsaved.current = null
    if (text !== null) actions.write(note.id, text)
  }
  const latestSave = useRef(save)
  latestSave.current = save
  // Removing a focused textarea does not fire blur, so keep what was typed.
  useEffect(() => () => latestSave.current(), [])

  useEffect(() => {
    if (!autoFocus) return
    textarea.current?.focus({ preventScroll: true })
    actions.focused()
  }, [autoFocus, actions])

  function onKeyDown(event: KeyboardEvent) {
    const arrow = arrows[event.key]
    if (!arrow || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    const step = event.shiftKey ? 40 : 10
    actions.nudge(note.id, arrow[0] * step, arrow[1] * step)
  }

  return (
    <div className="note-card nokey" role="group" aria-label={t('Canvas note')}>
      <div className="note-head">
        <button disabled={data.locked} type="button" className="note-grip" title={t('Move note with the arrow keys or by dragging')} aria-label={t('Move note with the arrow keys or by dragging')} onKeyDown={onKeyDown}>
          <StickyNote size={13} aria-hidden />{t('Note')}
        </button>
        <button disabled={data.locked} type="button" className="icon-button nodrag nopan" title={t('Delete note')} aria-label={t('Delete note')} onClick={() => { unsaved.current = null; actions.remove(note.id) }}>
          <Trash2 size={13} aria-hidden />
        </button>
      </div>
      <textarea
        readOnly={data.locked}
        ref={textarea}
        className="nodrag nopan nowheel"
        aria-label={t('Note text')}
        placeholder={t('Write a note…')}
        maxLength={contextLimit}
        value={draft}
        onChange={(event) => { setDraft(event.target.value); unsaved.current = event.target.value }}
        onBlur={save}
      />
    </div>
  )
})
