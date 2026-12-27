import { useEffect, useRef, useState } from 'react'
import { ActionError, explain, runAction } from '../ui/api.ts'
import type { useRun } from '../ui/kit.tsx'
import type { AfterSave } from './after-save.ts'
import { savedNote } from './saved-note.ts'
import { DRAFT_TEXT_LIMIT, draftLength } from './text-limit.ts'

interface Copy { text: string; revision: number }
interface Edit { text: string; base: Copy; saving?: string; problem?: { message: string; previous: Copy; revision?: number } }
interface Write { next?: string }
interface Saved extends Copy { after_save?: AfterSave }
interface SavedMaster { master: Copy; after_save?: AfterSave[] }

const conflict = 'The saved draft changed. Your edits are still in this field. Compare the two versions before saving.'
const inSync = (edit: Edit, saved: Copy) =>
  !edit.saving && !edit.problem && edit.base.revision === saved.revision && edit.text === saved.text

/** Keep the field, its last acknowledged revision and any later typing together until the read catches up. */
export function useComposeText(records: Map<string, Copy>, refresh: () => Promise<void>, run: ReturnType<typeof useRun>['run'], readError: string | null) {
  const [edits, setEdits] = useState(new Map<string, Edit>())
  const writes = useRef(new Map<string, Write>())

  function update(id: string, change: (previous: Edit) => Edit | null) {
    setEdits(previous => {
      const next = new Map(previous)
      const base = records.get(id)!
      const edit = change(previous.get(id) ?? { text: base.text, base })
      if (edit) next.set(id, edit)
      else next.delete(id)
      return next
    })
  }

  // A late read of an earlier revision can never clear newer input, including a deliberate undo.
  useEffect(() => {
    for (const [id, edit] of edits) {
      const saved = records.get(id)
      if (saved && inSync(edit, saved)) {
        update(id, current => current === edit ? null : current)
      }
    }
  }, [edits, records])

  function field(id: string, kind: 'master' | 'variant' | 'locked' = 'variant') {
    const saved = records.get(id)!
    const edit = edits.get(id)
    const text = edit?.text ?? saved.text
    const length = draftLength(text)
    const invalid = length > DRAFT_TEXT_LIMIT || !text.trim()
    const problem = edit?.problem?.message ?? (edit && !edit.saving && saved.revision > edit.base.revision ? conflict : null)
    // A failed write may already have landed. Never offer to replace words from the pre-failure read.
    const waiting = edit?.problem && (saved === edit.problem.previous || saved.revision < (edit.problem.revision ?? 0))

    // Only a blur requests a write. While one is in flight keep the latest blurred copy, never unblurred keystrokes.
    function save(revision: number) {
      if (invalid || waiting || kind === 'locked') return
      const active = writes.current.get(id)
      if (active) { active.next = text; return }
      const write: Write = { next: text }
      writes.current.set(id, write)
      void run(async () => {
        const changes: AfterSave[] = []
        try {
          while (write.next !== undefined) {
            const sent = write.next
            write.next = undefined
            update(id, current => ({ ...current, saving: sent, problem: undefined }))
            const args = { text: sent, expected_revision: revision, idempotency_key: crypto.randomUUID() }
            const result = kind === 'master'
              ? await runAction<SavedMaster>('stump.drafts.revise', { action: 'save_master', master_id: id, ...args })
              : await runAction<Saved>('stump.drafts.revise', { action: 'save', item_id: id, ...args })
            const confirmed = 'master' in result ? result.master : result
            if (confirmed.revision !== revision + 1 || confirmed.text !== sent)
              throw new ActionError('revision_conflict', { current_revision: confirmed.revision }, 409)
            revision = confirmed.revision
            if (result.after_save) changes.push(...[result.after_save].flat())
            update(id, current => ({ ...current, base: { revision: confirmed.revision, text: sent }, saving: undefined }))
            if (write.next === sent) break
          }
          return changes
        } catch (cause) {
          const latest = cause instanceof ActionError ? cause.fields.current_revision : null
          const message = cause instanceof ActionError && cause.code === 'revision_conflict' ? conflict
            : `Save could not be confirmed. Your edits are still here. ${explain(cause)}`
          const problem = { message, previous: saved, revision: typeof latest === 'number' ? latest : undefined }
          update(id, current => ({ ...current, saving: undefined, problem }))
          return null
        } finally {
          writes.current.delete(id)
          void refresh()
        }
      }, changes => changes ? savedNote(changes) : undefined)
    }

    const checking = edit && !problem && !edit.saving && text === edit.base.text && edit.base.revision > saved.revision
    const status = !edit || inSync(edit, saved) ? null : edit.saving === text ? 'Saving…'
      : checking ? readError ? 'Refresh draft to confirm the save' : 'Checking save…' : 'Unsaved'
    return {
      text, length, status, invalid,
      change: (value: string) => update(id, current => ({ ...current, text: value })),
      blur: () => {
        if (!edit || problem || !edit.saving && text === edit.base.text) return
        save(edit.base.revision)
      },
      recovery: problem ? <div className="st-panel">
        <p className="st-error" role="alert">{problem}</p>
        {waiting ? <p className="st-meta">Check the latest revision before continuing.</p> : <>
          <div className="st-meta">Saved revision {saved.revision}</div>
          <div className="st-saved-copy">{saved.text}</div>
          <p className="st-meta">{kind === 'locked' ? 'This post is no longer editable. Copy your changes before leaving.'
            : 'Leaving the field won’t retry. Include any changes you want to keep before saving.'}</p>
        </>}
        <div className="st-actions">
          <button className="st-button outline" type="button" onClick={() => void refresh()}>Check latest revision</button>
          {!waiting ? <button className="st-button outline" type="button" onClick={() => {
            if (text === saved.text || window.confirm('Replace your unsaved edits with the saved text?')) update(id, () => null)
          }}>Use saved text</button> : null}
          {!waiting && kind !== 'locked' ? <button className="st-button primary" type="button" disabled={invalid || saved.text === text} onClick={() => save(saved.revision)}>
            Save as revision {saved.revision + 1}
          </button> : null}
        </div>
      </div> : null,
    }
  }
  return { field, editing: edits.size > 0 }
}

export type ComposeField = ReturnType<ReturnType<typeof useComposeText>['field']>
