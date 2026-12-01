import { Link } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import { HydrationUnit } from '../../base/hydration/unit'
import { Disc } from '../drafting/disc.tsx'
import { networkName, type Variant } from '../drafting/view.ts'
import { runAction } from '../ui/api.ts'
import { FilePick, Outcome, SelectField, useLoaded, useRun, words } from '../ui/kit.tsx'
import { IMAGE_LIMIT, IMAGE_TYPES, type Image } from './store.ts'

interface Page { items: Image[]; next_offset: number | null }
interface Usage {
  media: Image
  items: { id: string; master_id: string | null; network: string | null; state: string; text: string | null; parts: string | null }[]
  ledger_entries: { id: string; network: string | null; state: string }[]
}

const call = <T,>(action: string, args: Record<string, unknown> = {}) => runAction<T>('stump.items.media', { action, ...args })
const rightNames = { company: 'Made by the company', licensed: 'Licensed', third_party: 'Someone else’s image' }

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function ImageLibrary({ variants, editable, mayManage, selected, onSelect, onAttach }: {
  variants: Variant[]; editable: Variant[]; mayManage: boolean; selected: string; onSelect(id: string): void; onAttach(): Promise<void>
}) {
  const [offset, setOffset] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [target, setTarget] = useState('')
  const library = useLoaded(() => call<Page>('list', { offset }))
  const details = useLoaded(() => selected ? call<Usage>('get', { media_id: selected }) : Promise.resolve(null))
  useEffect(() => { void library.refresh() }, [offset, library.refresh])
  useEffect(() => { void details.refresh() }, [selected, details.refresh])
  const { busy, message, run } = useRun()
  const [fileError, setFileError] = useState('')
  const nextOffset = library.data?.next_offset ?? null
  const usage = details.data?.media.id === selected ? details.data : null
  const image = usage?.media
  const available = editable.filter(variant => !variant.media.some(media => media.id === selected))
  const targetId = available.length === 1 ? available[0]!.item_id : available.some(variant => variant.item_id === target) ? target : ''

  async function save(event: FormEvent<HTMLFormElement>, existing?: Image) {
    event.preventDefault()
    setFileError('')
    const fields = new FormData(event.currentTarget)
    const alt = String(fields.get('alt') ?? '')
    const rights = fields.get('rights') || null
    const rights_note = String(fields.get('rights_note') ?? '')
    const file = fields.get('image') as File | null
    if (!existing && (!file || !IMAGE_TYPES.includes(file.type) || file.size > IMAGE_LIMIT)) {
      setFileError(`Choose a PNG, JPEG, GIF or WebP image up to ${IMAGE_LIMIT.toLocaleString()} bytes.`)
      return
    }
    const result = await run(async () => existing
      ? call<{ media: Image }>('set_details', { media_id: existing.id, alt, rights, rights_note })
      : call<{ media: Image }>('upload', { file: { name: file!.name, type: file!.type, base64: await base64(file!) }, alt, rights, rights_note }),
    () => existing ? 'Image details saved.' : 'Image saved to the library.')
    if (!result) return
    setUploading(false)
    onSelect(result.media.id)
    if (!existing) setOffset(0)
    await Promise.all([library.refresh(), details.refresh(), onAttach()])
  }

  async function attach() {
    const variant = available.find(item => item.item_id === targetId)
    if (!variant || !image) return
    const result = await run(() => call('attach_saved', { media_id: image.id, item_id: variant.item_id, expected_revision: variant.revision }), () => 'Image attached.')
    if (result) await Promise.all([details.refresh(), onAttach()])
  }

  return <HydrationUnit>
    <section className="st-card st-image-library" id="image-library" aria-labelledby="image-library-title">
      <h2 className="st-card-head" id="image-library-title"><Disc icon="grid" />Image library</h2>
      {variants.filter(variant => variant.media.length).map(variant => <p key={variant.item_id} className="st-meta">
        {variants.length > 1 ? `${networkName(variant.network)} images` : 'Attached images'} · {variant.media.map(media => media.name).join(', ')}
      </p>)}
      <div className="st-form">
        <SelectField label="Library image" value={selected} onChange={event => { onSelect(event.target.value); setUploading(false) }}>
          <option value="">Choose an image</option>
          {image && !library.data?.items.some(item => item.id === image.id) ? <option value={image.id}>{image.name}</option> : null}
          {library.data?.items.map(item => <option key={item.id} value={item.id}>{item.name}{item.alt ? ` · ${item.alt}` : ''}</option>)}
        </SelectField>
        {mayManage ? <div><button type="button" className="st-button" aria-expanded={uploading} onClick={() => { setUploading(!uploading); setFileError('') }}>{uploading ? 'Cancel upload' : 'Upload image'}</button></div> : null}
      </div>
      {offset > 0 || nextOffset !== null ? <div className="st-actions">
        {offset > 0 ? <button type="button" className="st-button small" onClick={() => setOffset(Math.max(0, offset - 50))}>Previous images</button> : null}
        {nextOffset !== null ? <button type="button" className="st-button small" onClick={() => setOffset(nextOffset)}>More images</button> : null}
      </div> : null}
      {library.data && !library.data.items.length && !uploading ? <p className="st-meta">No images in the library yet.</p> : null}
      {uploading ? <form className="st-image-details" onSubmit={event => void save(event)}>
        <FilePick name="image" label="Choose an image file" accept={IMAGE_TYPES.join(',')} />
        <ImageFields />
        <div><button className="st-button primary" type="submit" disabled={busy}>Save image</button></div>
      </form> : null}
      {image && usage && !uploading ? <div className="st-image-details">
        <img className="st-image-preview" src={`/app/api/media/${encodeURIComponent(image.id)}`} alt={image.alt ?? ''} />
        {mayManage ? <form key={JSON.stringify(image)} className="st-image-details" onSubmit={event => void save(event, image)}>
          <ImageFields image={image} />
          <div><button className="st-button" type="submit" disabled={busy}>Save image details</button></div>
        </form> : <p>{image.alt ?? 'Alt text missing'} · {image.rights ? rightNames[image.rights] : 'Usage rights missing'}</p>}
        {available.length ? <div className="st-form">
          {available.length > 1 ? <SelectField label="Attach to draft" value={targetId} onChange={event => setTarget(event.target.value)}>
            <option value="">Choose a draft</option>
            {available.map(variant => <option key={variant.item_id} value={variant.item_id}>{variant.handle ?? networkName(variant.network)}</option>)}
          </SelectField> : null}
          <div><button className="st-button primary" type="button" disabled={!targetId || busy} onClick={() => void attach()}>Attach image</button></div>
        </div> : null}
        <details open>
          <summary>Usage history</summary>
          <h3>Drafts and posts</h3>
          {usage.items.length ? <ul>{usage.items.map(item => <li key={item.id}>
            <Link to="/app/compose" search={item.master_id ? { master: item.master_id } : { item: item.id }}>{draftLabel(item)}</Link>
            <span className="st-meta"> · {networkName(item.network)} · {words(item.state)}</span>
          </li>)}</ul> : <p className="st-meta">No drafts use this image.</p>}
          <h3>Ledger entries</h3>
          {usage.ledger_entries.length ? <ul>{usage.ledger_entries.map(entry => <li key={entry.id}>
            <Link to="/app/ledger" search={{ entry: entry.id }}>{networkName(entry.network)} · {words(entry.state)}</Link>
          </li>)}</ul> : <p className="st-meta">No ledger entries use this image.</p>}
        </details>
      </div> : null}
      {fileError || library.error || details.error ? <p className="st-error" role="alert">{fileError || library.error || details.error}</p> : null}
      <Outcome message={message} />
    </section>
  </HydrationUnit>
}

function draftLabel(item: Usage['items'][number]) {
  const text = (item.text ?? (item.parts ? (JSON.parse(item.parts) as string[])[0] : '') ?? '').trim()
  return text.length > 80 ? `${text.slice(0, 79)}…` : text || 'Draft'
}

function ImageFields({ image }: { image?: Image }) {
  const [rights, setRights] = useState(image?.rights ?? '')
  return <div className="st-form">
    <label className="st-field">Alt text<input name="alt" defaultValue={image?.alt ?? ''} maxLength={2000} /></label>
    <SelectField label="Usage rights" name="rights" value={rights} onChange={event => setRights(event.target.value as typeof rights)}>
      <option value="">Choose rights</option>
      {Object.entries(rightNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </SelectField>
    {rights === 'licensed' || rights === 'third_party' ? <label className="st-field">{rights === 'licensed' ? 'License source' : 'Recorded permission'}
      <input name="rights_note" defaultValue={image?.rights_note ?? ''} maxLength={2000} />
    </label> : null}
  </div>
}
