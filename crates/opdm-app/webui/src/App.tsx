import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Link2, ArrowDown, Bell, Settings, ArrowLeft } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useStore } from '@/store/useStore'
import { BatchPopup } from '@/components/BatchPopup'
import { cn } from '@/lib/utils'

// Home needs no nav entry (it is the index route); the header's right cell is
// the notification bell (analyze popup) + Settings.
const nav = [{ to: '/settings', label: 'Settings', Icon: Settings }]

// Boot skeleton: mimics the Home list rows (fade-in container + pulsing bars).
// RULE: fade/pulse only — never `slide-in-from-*` inside a scroll container (§8 flicker).
const SKEL_COLS = 'grid-cols-[2rem_minmax(0,2fr)_6rem_9rem_minmax(8rem,1fr)_2.5rem]'
function BootSkeleton() {
  return (
    <div className="scroll-y h-full animate-in fade-in duration-200" aria-busy="true">
      <div className="h-11 border-b bg-card" />
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className={cn('grid items-center gap-x-3 border-b px-3 py-2 animate-pulse', SKEL_COLS)}>
          <div className="size-4 rounded border" />
          <div className="min-w-0 space-y-2"><div className="h-3.5 w-2/3 rounded bg-muted" /><div className="h-2.5 w-1/2 rounded bg-muted" /></div>
          <div className="h-3 w-12 rounded bg-muted" />
          <div className="h-5 w-16 rounded-full bg-muted" />
          <div className="h-2 w-full rounded bg-muted" />
          <div className="size-7 rounded bg-muted" />
        </div>
      ))}
    </div>
  )
}

export default function App() {
  const boot = useStore(s => s.boot); const ready = useStore(s => s.ready)
  // batch cards: an incoming payload that CREATES a card (extension send)
  // opens the bell popup — probe updates never create cards, so nothing
  // yanks mid-review (§8). The popup hides again via the bell, or by itself
  // when its last tab goes (cleared / downloaded).
  const batchAdded = useStore(s => s.batchAdded)
  const batchCount = useStore(s => s.batch.length)
  const [popupOpen, setPopupOpen] = useState(false)
  const [url, setUrl] = useState(''); const loc = useLocation()
  // Settings replaces the whole header with a back button (no link box / bell / gear).
  const onSettings = loc.pathname.startsWith('/settings')
  const pathRef = useRef(loc.pathname); pathRef.current = loc.pathname
  // auto download lives in the header (left cell, where the wordmark was) —
  // always visible, mirrors Settings → Downloads; per-card countdowns start
  // on ready cards when it is on (store.setAuto)
  const auto = useStore(s => s.settings.autoDownload)
  const setAuto = useStore(s => s.setAuto)
  const seenBatch = useRef(0)
  useEffect(() => { void boot() }, [boot])
  useEffect(() => {
    if (batchAdded > seenBatch.current) {
      seenBatch.current = batchAdded
      // no bell on Settings — don't pop the analyze modal over the back bar
      if (!pathRef.current.startsWith('/settings')) setPopupOpen(true)
    }
  }, [batchAdded])
  useEffect(() => { if (onSettings) setPopupOpen(false) }, [onSettings])
  // modal dismissal: Escape closes (click-outside is on the backdrop above)
  useEffect(() => {
    if (!popupOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPopupOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [popupOpen])
  const theme = useStore(s => s.settings.theme)
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'auto' && mq.matches))
    apply(); mq.addEventListener('change', apply); return () => mq.removeEventListener('change', apply)
  }, [theme])
  // header paste box: multi-links land in the batch and open the popup (§5)
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); const u = url.trim(); if (!u) return
    setUrl(''); useStore.getState().addLinks(u); setPopupOpen(true)
  }
  return (
    <div className="flex h-screen flex-col">
      {onSettings ? (
        // Settings has no global header: the back button IS its header bar.
        <header className="flex items-center border-b bg-card/80 px-4 py-2 backdrop-blur">
          <NavLink to="/" aria-label="Back to downloads" title="Back to downloads"
            className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground">
            <ArrowLeft className="size-5" />Back to downloads
          </NavLink>
        </header>
      ) : (
      <header className="grid grid-cols-[1fr_minmax(0,34rem)_1fr] items-center gap-2 border-b bg-card/80 px-4 py-2 backdrop-blur">
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs" title="Start each download automatically 5 s after analysis">
          <Switch checked={auto} onCheckedChange={v => void setAuto(v === true)} aria-label="Auto download" />
          Auto download
        </label>
        <form onSubmit={submit} className="group relative">
          <Link2 className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within:text-primary" />
          <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="Paste a link to download" className="h-10 rounded-full pl-9 pr-10 transition-shadow focus-visible:shadow-[0_0_0_4px_color-mix(in_oklch,var(--primary)_15%,transparent)]" />
          <button type="submit" aria-label="Analyze link" className={cn('absolute right-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full bg-primary text-primary-foreground transition-all', url ? 'scale-100 opacity-100' : 'scale-75 opacity-0 pointer-events-none')}><ArrowDown className="size-4 -rotate-90" /></button>
        </form>
        <nav className="flex items-start justify-end gap-2">
          <div className="relative">
            <button type="button" aria-label="New downloads" title="New downloads" onClick={() => setPopupOpen(o => !o)}
              className={cn('relative grid size-8 place-items-center rounded-md transition-colors', popupOpen && batchCount > 0 ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>
              <Bell className="size-5" />
              {batchCount > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-primary px-2 text-xs font-semibold text-primary-foreground">{batchCount}</span>}
            </button>
          </div>
          {nav.map(({ to, label, Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} aria-label={label} title={label}
              className={({ isActive }) => cn('grid size-8 place-items-center rounded-md transition-colors', isActive ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>
              <Icon className="size-5" />
            </NavLink>
          ))}
        </nav>
      </header>
      )}
      <main key={loc.pathname} className="min-h-0 flex-1 overflow-hidden animate-in fade-in duration-200">
        {ready ? <Outlet /> : <BootSkeleton />}
      </main>
      {/* Modal at the ROOT, not inside <header>: the header's backdrop-blur
          (backdrop-filter) would make it the containing block for `fixed`
          descendants, trapping the dialog in the header strip. */}
      {popupOpen && batchCount > 0 && (
        <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pb-3 pt-[100px]" role="dialog" aria-modal="true" aria-label="New downloads">
          <div className="absolute inset-0 bg-black/50 animate-in fade-in duration-200" onClick={() => setPopupOpen(false)} />
          <div className="relative w-[min(47.5rem,94vw)]" onClick={e => e.stopPropagation()}>
            <BatchPopup />
          </div>
        </div>
      )}
    </div>
  )
}
