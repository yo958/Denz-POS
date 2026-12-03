'use client';

import React, { useEffect, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useSearchParams } from 'next/navigation';
import { BedDouble, User, CalendarDays, Receipt, LogOut, Plus, Pencil, Archive, ArchiveRestore, Trash2, X } from 'lucide-react';
import { useProducts, useStays, useCurrentStaff, useSettings } from '@/lib/hooks/useStore';
import { useTabsSince } from '@/lib/hooks/useTabsSince';
import type { Tab } from '@/lib/types';
import { fmtCur } from '@/lib/format';
import { getStore } from '@/lib/store/store';
import { newId } from '@/lib/domain/id';
import { createStayAndFolio, findActiveStayByRoom, findUpcomingStayByRoom } from '@/lib/domain/stays';
import { CheckInDialog } from '@/components/rooms/CheckInDialog';
import { confirm } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import {
  formatDate, formatElapsed, lineKey, lineUnitPrice, lineEffectiveUnitPrice, modifiersSummary, tabGrandTotal,
} from '@/lib/domain/tabs';
import type { Product, Stay, RoomSeason } from '@/lib/types';
import { db } from '@/lib/firebase';
import { doc, setDoc, deleteField } from 'firebase/firestore';

export default function RoomsPage() {
  const products     = useProducts();
  const stays        = useStays();
  const { tabs }     = useFolioTabs();
  const me           = useCurrentStaff();
  const cur          = useSettings().currency;
  const store        = getStore();
  const searchParams = useSearchParams();

  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing]           = useState<Product | null>(null);
  const [creating, setCreating]         = useState(false);
  const [checkInRoom, setCheckInRoom]   = useState<Product | null>(null);
  const [folioStay, setFolioStay]       = useState<Stay | null>(null);

  /* Auto-open a stay's folio when arriving from the calendar via ?stayId= */
  useEffect(() => {
    const id = searchParams.get('stayId');
    if (!id || stays.length === 0) return;
    const stay = stays.find(s => s.id === id);
    if (stay) setFolioStay(stay);
  }, [searchParams, stays]);

  // One-time migration: write any existing room images to product-images collection
  // (images stored inline in the products slice exceed Firestore's 1MB limit and are silently dropped)
  useEffect(() => {
    const roomProducts = products.filter(p => p.category === 'rooms' && p.image);
    roomProducts.forEach(room => {
      setDoc(doc(db, 'product-images', room.id), { image: room.image }, { merge: true })
        .catch(() => {});
    });
  }, [products.filter(p => p.category === 'rooms').map(p => p.id).join(',')]);

  const rooms = products.filter(p => p.category === 'rooms' && (showArchived || !p.archived));
  // A room is available only if it has no active stay (current or upcoming) at all.
  const availableCount = products.filter(p =>
    p.category === 'rooms' && !p.archived && !stays.some(s => s.status === 'active' && s.roomId === p.id),
  ).length;

  function handleCheckIn(data: { guestName: string; guestPhone?: string; nights: number; checkInAt: Date; checkOutAt: Date; notes?: string; customerId?: string }) {
    if (!checkInRoom) return;
    const { stay, folio } = createStayAndFolio({ room: checkInRoom, ...data });
    store.tabs.set(prev => [folio, ...prev]);
    store.stays.set(prev => [stay, ...prev]);
    store.log('stay.checkin', `${stay.guestName} → ${stay.roomName} · ${stay.nights}n`, me?.id);
    setCheckInRoom(null);
    toast.success(`${stay.guestName} checked into ${stay.roomName}`);
  }

  async function handleCheckOut(stay: Stay) {
    const folio = tabs.find(t => t.id === stay.folioTabId);
    const total = folio ? tabGrandTotal(folio.items, folio.discount) : 0;
    const ok = await confirm({
      title: `Check out ${stay.guestName}?`,
      message: `Outstanding folio: ${cur}${fmtCur(total)}. The folio tab must already be paid before check-out.`,
      danger: false,
      confirmLabel: 'Check out',
    });
    if (!ok) return;

    if (folio && folio.status === 'open') {
      toast.error('Settle the folio first (Card / Cash).');
      return;
    }

    store.stays.set(prev => prev.map(s => s.id === stay.id ? { ...s, status: 'checked-out', checkOutAt: new Date() } : s));
    store.log('stay.checkout', `${stay.guestName} · ${stay.roomName}`, me?.id);
    toast.success(`${stay.guestName} checked out`);
  }

  async function handleDelete(room: Product) {
    const hasAnyStay = stays.some(s => s.status === 'active' && s.roomId === room.id);
    if (hasAnyStay) {
      toast.error('Cancel all bookings for this room before deleting.');
      return;
    }
    const ok = await confirm({
      title: `Permanently delete "${room.name}"?`,
      message: 'This cannot be undone. All room data will be removed.',
      danger: true,
      confirmLabel: 'Delete',
      requireManagerPin: true,
    });
    if (!ok) return;
    store.products.set(prev => prev.filter(p => p.id !== room.id));
    store.log('product.delete', `Deleted room ${room.name}`, me?.id);
    toast.success(`${room.name} deleted`);
  }

  function handleSave(form: Product) {
    const exists = products.some(p => p.id === form.id);
    if (exists) {
      store.products.set(prev => prev.map(p => p.id === form.id ? form : p));
      store.log('product.update', form.name, me?.id);
      toast.success('Room updated');
    } else {
      store.products.set(prev => [...prev, form]);
      store.log('product.create', form.name, me?.id);
      toast.success('Room added');
    }
    // Write image to its own Firestore doc so the website can display it
    // (the products slice strips images to stay under Firestore's 1 MB limit).
    const imgRef = doc(db, 'product-images', form.id);
    if (form.image) {
      setDoc(imgRef, { image: form.image }, { merge: true })
        .catch(e => console.warn('[product-images] write error', e));
    } else {
      setDoc(imgRef, { image: deleteField() }, { merge: true })
        .catch(e => console.warn('[product-images] delete error', e));
    }
    setEditing(null);
    setCreating(false);
  }

  async function handleArchive(room: Product) {
    const hasAnyStay = stays.some(s => s.status === 'active' && s.roomId === room.id);
    if (!room.archived && hasAnyStay) {
      toast.error('Cancel all bookings for this room before archiving.');
      return;
    }
    const ok = await confirm({
      title: room.archived ? `Restore ${room.name}?` : `Archive ${room.name}?`,
      message: room.archived ? 'Room will appear again.' : 'Room will be hidden from this list.',
      confirmLabel: room.archived ? 'Restore' : 'Archive',
      requireManagerPin: !room.archived,
    });
    if (!ok) return;
    store.products.set(prev => prev.map(p => p.id === room.id ? { ...p, archived: !room.archived } : p));
    store.log(room.archived ? 'product.update' : 'product.delete', `${room.archived ? 'Restored' : 'Archived'} ${room.name}`, me?.id);
    toast.success(room.archived ? 'Restored' : 'Archived');
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <header className="flex items-center justify-between px-6 py-4 border-b border-border glass-strong">
        <div>
          <h1 className="text-lg font-semibold">Guestrooms</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {products.filter(p => p.category === 'rooms' && !p.archived).length} rooms · {availableCount} available
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowArchived(s => !s)}
            className="h-9 px-3 rounded-xl text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer"
          >
            {showArchived ? 'Hide archived' : 'Show archived'}
          </button>
          <button
            onClick={() => setCreating(true)}
            className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-sm font-medium bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <Plus size={15} strokeWidth={2.5} /> Add Room
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {rooms.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-center">
            <BedDouble size={36} className="text-muted-foreground/30 mb-3" strokeWidth={1.2} />
            <p className="text-sm text-muted-foreground">No rooms yet. Click <strong>Add Room</strong> to get started.</p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {rooms.map(room => {
              const stay        = findActiveStayByRoom(stays, room.id);
              const reservation = stay ? null : findUpcomingStayByRoom(stays, room.id);
              const displayStay = stay ?? reservation;
              const folio       = displayStay ? tabs.find(t => t.id === displayStay.folioTabId) : null;
              const folioTotal  = folio ? tabGrandTotal(folio.items, folio.discount) : 0;
              return (
                <div key={room.id} className={`flex flex-col rounded-2xl border border-border bg-white/60 dark:bg-white/5 overflow-hidden ${room.archived ? 'opacity-50' : ''}`}>
                  <div className="h-32 bg-gradient-to-br from-stone-100 to-stone-200 dark:from-stone-900 dark:to-stone-800 flex items-center justify-center overflow-hidden relative group">
                    {room.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={room.image} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <BedDouble size={36} className="text-stone-400 dark:text-stone-600" strokeWidth={1.2} />
                    )}
                    <div className="absolute top-2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        onClick={() => setEditing(room)}
                        aria-label={`Edit ${room.name}`}
                        className="flex items-center justify-center w-7 h-7 rounded-lg bg-white/80 dark:bg-black/60 text-foreground hover:bg-white dark:hover:bg-black/80 transition-colors cursor-pointer shadow-sm"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        onClick={() => handleArchive(room)}
                        aria-label={room.archived ? `Restore ${room.name}` : `Archive ${room.name}`}
                        className="flex items-center justify-center w-7 h-7 rounded-lg bg-white/80 dark:bg-black/60 text-foreground hover:bg-white dark:hover:bg-black/80 transition-colors cursor-pointer shadow-sm"
                      >
                        {room.archived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
                      </button>
                      {me?.role === 'manager' && (
                        <button
                          onClick={() => handleDelete(room)}
                          aria-label={`Delete ${room.name}`}
                          title="Permanently delete"
                          className="flex items-center justify-center w-7 h-7 rounded-lg bg-white/80 dark:bg-black/60 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/60 transition-colors cursor-pointer shadow-sm"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col gap-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="text-sm font-semibold leading-tight">{room.name}</h2>
                      <span className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full ${
                        room.archived
                          ? 'bg-stone-200 text-stone-700 dark:bg-stone-800 dark:text-stone-300'
                          : stay
                            ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400'
                            : reservation
                              ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400'
                      }`}>
                        {room.archived ? 'Archived' : stay ? 'Occupied' : reservation ? 'Reserved' : 'Available'}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">{room.description}</p>

                    {displayStay && (
                      <div className="space-y-1.5 text-xs">
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <User size={12} strokeWidth={2} />
                          <span>{displayStay.guestName}</span>
                        </div>
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <CalendarDays size={12} strokeWidth={2} />
                          <span>Check-in: {formatDate(displayStay.checkInAt)} · {displayStay.nights}n</span>
                        </div>
                        {stay?.checkOutAt && (
                          <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-400">
                            <CalendarDays size={12} strokeWidth={2} />
                            <span>Check-out: {new Date(stay.checkOutAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                          </div>
                        )}
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <Receipt size={12} strokeWidth={2} />
                          <span>Folio {cur}{fmtCur(folioTotal)} {folio?.status === 'paid' && '(paid)'}</span>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-border">
                      <span className="text-sm font-bold">{cur}{room.price}<span className="text-xs font-normal text-muted-foreground">/night</span></span>
                      {!room.archived && (
                        !displayStay ? (
                          <button onClick={() => setCheckInRoom(room)} className="h-8 px-3 rounded-xl text-xs font-medium bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                            Check In
                          </button>
                        ) : stay ? (
                          <div className="flex gap-1.5">
                            <button onClick={() => setFolioStay(stay)} className="h-8 px-3 rounded-xl text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 transition-colors cursor-pointer">
                              View Folio
                            </button>
                            <button
                              onClick={() => handleCheckOut(stay)}
                              aria-label={`Check out ${stay.guestName}`}
                              className="flex items-center justify-center w-8 h-8 rounded-xl border border-border text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
                            >
                              <LogOut size={13} />
                            </button>
                          </div>
                        ) : (
                          <button onClick={() => setFolioStay(reservation!)} className="h-8 px-3 rounded-xl text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 transition-colors cursor-pointer">
                            View Folio
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {(editing || creating) && (
        <RoomDialog
          room={editing}
          isManager={me?.role === 'manager'}
          onClose={() => { setEditing(null); setCreating(false); }}
          onSave={handleSave}
        />
      )}

      <CheckInDialog
        open={!!checkInRoom}
        room={checkInRoom}
        onClose={() => setCheckInRoom(null)}
        onCheckIn={handleCheckIn}
      />

      <FolioPanel stay={folioStay} onClose={() => setFolioStay(null)} />
    </div>
  );
}

interface RoomDialogProps {
  room: Product | null;
  isManager: boolean;
  onClose: () => void;
  onSave: (p: Product) => void;
}

function RoomDialog({ room, isManager, onClose, onSave }: RoomDialogProps) {
  const [form, setForm] = useState<Product>(room ?? {
    id: newId('prod'),
    name: '',
    price: 0,
    category: 'rooms',
    description: '',
    stock: null,
    lowStockAt: null,
    cost: null,
    image: null,
    glyph: null,
    sendToKitchen: false,
  });

  async function handleImageFile(file: File) {
    if (!file.type.startsWith('image/')) { toast.error('Pick an image file'); return; }
    try {
      const dataUrl = await downscaleImage(file, 800, 0.85);
      setForm(f => ({ ...f, image: dataUrl }));
    } catch {
      toast.error('Could not read image');
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Name required'); return; }
    if (form.price < 0) { toast.error('Price must be ≥ 0'); return; }
    onSave({ ...form, name: form.name.trim() });
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 dark:bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <form onSubmit={submit} className="relative w-full max-w-md glass-strong rounded-3xl p-6 shadow-2xl space-y-4 overflow-y-auto max-h-[90vh]">
        <h2 className="text-lg font-semibold">{room ? 'Edit room' : 'Add room'}</h2>

        <Field label="Name">
          <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} autoFocus className={inputCls} />
        </Field>

        <Field label="Nightly rate">
          <input type="number" min={0} step={0.01} value={form.price || ''} onChange={e => setForm({ ...form, price: parseFloat(e.target.value) || 0 })} className={inputCls + ' tabular-nums'} />
        </Field>

        {isManager && (
          <Field label="Cost per night">
            <input type="number" min={0} step={0.01} value={form.cost ?? ''} onChange={e => setForm({ ...form, cost: e.target.value === '' ? null : parseFloat(e.target.value) || 0 })} placeholder="—" className={inputCls + ' tabular-nums'} />
          </Field>
        )}

        <Field label="Short description">
          <input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className={inputCls} />
        </Field>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Full page description</span>
          <RichTextEditor
            value={form.longDescription ?? ''}
            onChange={v => setForm(f => ({ ...f, longDescription: v }))}
          />
        </div>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Photo</span>
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-20 h-16 rounded-xl border border-border bg-black/5 dark:bg-white/5 overflow-hidden shrink-0">
              {form.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={form.image} alt="" className="w-full h-full object-cover" />
              ) : (
                <BedDouble size={24} className="text-muted-foreground/40" strokeWidth={1.2} />
              )}
            </div>
            <div className="flex-1 flex gap-2">
              <label className="flex-1 h-9 px-3 rounded-xl text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer flex items-center justify-center">
                {form.image ? 'Replace photo' : 'Upload photo'}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) handleImageFile(f); e.target.value = ''; }}
                />
              </label>
              {form.image && (
                <button type="button" onClick={() => setForm({ ...form, image: null })} className="h-9 px-3 rounded-xl text-xs font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer">
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Gallery */}
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Gallery <span className="normal-case font-normal">({(form.gallery?.length ?? 0)}/6)</span>
            </span>
            {(form.gallery?.length ?? 0) < 6 && (
              <label className="flex items-center gap-1 h-6 px-2 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer">
                <Plus size={11} strokeWidth={2.5} /> Add photos
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={async (e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    const current = form.gallery ?? [];
                    const slots = 6 - current.length;
                    const toAdd = files.slice(0, slots);
                    const results: string[] = [];
                    for (const f of toAdd) {
                      try {
                        results.push(await downscaleImage(f, 600, 0.75));
                      } catch { /* skip bad files */ }
                    }
                    if (results.length) setForm(prev => ({ ...prev, gallery: [...(prev.gallery ?? []), ...results] }));
                  }}
                />
              </label>
            )}
          </div>
          {(form.gallery?.length ?? 0) === 0 ? (
            <p className="text-xs text-muted-foreground">No gallery images — add up to 6 photos.</p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {(form.gallery ?? []).map((src, i) => (
                <div key={i} className="relative aspect-[4/3] rounded-xl overflow-hidden border border-border group">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={src} alt="" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setForm(prev => ({ ...prev, gallery: (prev.gallery ?? []).filter((_, j) => j !== i) }))}
                    className="absolute top-1 right-1 flex items-center justify-center w-6 h-6 rounded-full bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Seasonal Pricing */}
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Seasonal Pricing</span>
            {(form.seasons?.length ?? 0) < 4 && (
              <button
                type="button"
                onClick={() => setForm(f => ({
                  ...f,
                  seasons: [...(f.seasons ?? []), { name: '', price: 0, startMonth: 1, startDay: 1, endMonth: 6, endDay: 30 }],
                }))}
                className="flex items-center gap-1 h-6 px-2 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
              >
                <Plus size={11} strokeWidth={2.5} /> Add season
              </button>
            )}
          </div>
          {(form.seasons?.length ?? 0) === 0 && (
            <p className="text-xs text-muted-foreground">No seasons set — base rate applies year-round.</p>
          )}
          {(form.seasons ?? []).map((season, i) => (
            <div key={i} className="rounded-xl border border-border bg-black/3 dark:bg-white/3 p-3 space-y-2">
              <div className="flex items-center gap-2">
                <input
                  value={season.name}
                  onChange={e => setForm(f => ({ ...f, seasons: (f.seasons ?? []).map((s, j) => j === i ? { ...s, name: e.target.value } : s) }))}
                  placeholder="Season name (e.g. High Season)"
                  className={inputCls + ' flex-1'}
                />
                <button
                  type="button"
                  onClick={() => setForm(f => ({ ...f, seasons: (f.seasons ?? []).filter((_, j) => j !== i) }))}
                  className="flex items-center justify-center w-8 h-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer shrink-0"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex-1 space-y-0.5">
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Price / night</span>
                  <input
                    type="number" min={0} step={0.01}
                    value={season.price || ''}
                    onChange={e => setForm(f => ({ ...f, seasons: (f.seasons ?? []).map((s, j) => j === i ? { ...s, price: parseFloat(e.target.value) || 0 } : s) }))}
                    className={inputCls + ' tabular-nums'}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-0.5">
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Start (month / day)</span>
                  <div className="flex gap-1">
                    <select
                      value={season.startMonth}
                      onChange={e => setForm(f => ({ ...f, seasons: (f.seasons ?? []).map((s, j) => j === i ? { ...s, startMonth: parseInt(e.target.value) } : s) }))}
                      className={inputCls + ' flex-1'}
                    >
                      {MONTHS.map((m, idx) => <option key={idx} value={idx + 1}>{m}</option>)}
                    </select>
                    <input
                      type="number" min={1} max={31}
                      value={season.startDay}
                      onChange={e => setForm(f => ({ ...f, seasons: (f.seasons ?? []).map((s, j) => j === i ? { ...s, startDay: parseInt(e.target.value) || 1 } : s) }))}
                      className={inputCls + ' w-14 tabular-nums'}
                    />
                  </div>
                </div>
                <div className="space-y-0.5">
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wide">End (month / day)</span>
                  <div className="flex gap-1">
                    <select
                      value={season.endMonth}
                      onChange={e => setForm(f => ({ ...f, seasons: (f.seasons ?? []).map((s, j) => j === i ? { ...s, endMonth: parseInt(e.target.value) } : s) }))}
                      className={inputCls + ' flex-1'}
                    >
                      {MONTHS.map((m, idx) => <option key={idx} value={idx + 1}>{m}</option>)}
                    </select>
                    <input
                      type="number" min={1} max={31}
                      value={season.endDay}
                      onChange={e => setForm(f => ({ ...f, seasons: (f.seasons ?? []).map((s, j) => j === i ? { ...s, endDay: parseInt(e.target.value) || 1 } : s) }))}
                      className={inputCls + ' w-14 tabular-nums'}
                    />
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Block website bookings */}
        <label className="flex items-start gap-3 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={form.blocked ?? false}
            onChange={e => setForm({ ...form, blocked: e.target.checked })}
            className="mt-0.5 w-4 h-4 rounded border-border accent-primary cursor-pointer"
          />
          <div>
            <p className="text-sm font-medium">Block website bookings</p>
            <p className="text-xs text-muted-foreground">Prevents new enquiries from the website (e.g. room under renovation).</p>
          </div>
        </label>

        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 h-11 rounded-2xl text-sm font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 active:scale-95 transition-all cursor-pointer">Cancel</button>
          <button type="submit" className="flex-1 h-11 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all cursor-pointer">{room ? 'Save' : 'Add'}</button>
        </div>
      </form>
    </div>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ── Rich text editor (TipTap WYSIWYG) ────────────────────────────
function RichTextEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: value,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML());
    },
  });

  if (!editor) return null;

  const btn = (active: boolean) =>
    `px-2 h-7 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
      active
        ? 'border-primary bg-primary text-primary-foreground'
        : 'border-border bg-white/50 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10'
    }`;

  return (
    <div className="rounded-xl border border-border overflow-hidden">
      {/* Toolbar */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-border bg-white/30 dark:bg-black/20 flex-wrap">
        <button type="button" className={btn(editor.isActive('heading', { level: 2 }))} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>H2</button>
        <button type="button" className={btn(editor.isActive('heading', { level: 3 }))} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>H3</button>
        <span className="w-px h-4 bg-border mx-0.5" />
        <button type="button" className={`${btn(editor.isActive('bold'))} font-bold`} onClick={() => editor.chain().focus().toggleBold().run()}>B</button>
        <button type="button" className={`${btn(editor.isActive('italic'))} italic`} onClick={() => editor.chain().focus().toggleItalic().run()}>I</button>
        <span className="w-px h-4 bg-border mx-0.5" />
        <button type="button" className={btn(editor.isActive('bulletList'))} onClick={() => editor.chain().focus().toggleBulletList().run()}>• List</button>
        <button type="button" className={btn(editor.isActive('orderedList'))} onClick={() => editor.chain().focus().toggleOrderedList().run()}>1. List</button>
      </div>
      {/* Editor canvas */}
      <EditorContent
        editor={editor}
        className={[
          'min-h-[160px] px-3 py-2.5 text-sm bg-black/3 dark:bg-white/3',
          '[&_.ProseMirror]:outline-none [&_.ProseMirror]:min-h-[140px]',
          '[&_.ProseMirror_h2]:text-lg [&_.ProseMirror_h2]:font-bold [&_.ProseMirror_h2]:mt-3 [&_.ProseMirror_h2]:mb-1',
          '[&_.ProseMirror_h3]:text-base [&_.ProseMirror_h3]:font-bold [&_.ProseMirror_h3]:mt-2 [&_.ProseMirror_h3]:mb-0.5',
          '[&_.ProseMirror_p]:my-1',
          '[&_.ProseMirror_strong]:font-bold',
          '[&_.ProseMirror_em]:italic',
          '[&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-5',
          '[&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-5',
          '[&_.ProseMirror_li]:my-0.5',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:text-muted-foreground/50',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left',
          '[&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none',
        ].join(' ')}
      />
    </div>
  );
}

/**
 * Tabs incl. folios that were settled before today (prepaid stays): the live
 * set only carries today's settled tabs, so fetch the archive back to the
 * earliest active/upcoming stay's check-in (minus 60 days for prepayment).
 */
function useFolioTabs(): { tabs: Tab[] } {
  const stays = useStays();
  const earliest = stays
    .filter(s => s.status === 'active')
    .reduce((m, s) => Math.min(m, new Date(s.checkInAt).getTime()), Infinity);
  const DAY = 86_400_000;
  const since = Number.isFinite(earliest) ? Math.floor((earliest - 60 * DAY) / DAY) * DAY : null;
  return useTabsSince(since);
}

function FolioPanel({ stay, onClose }: { stay: Stay | null; onClose: () => void }) {
  const { tabs } = useFolioTabs();
  const cur = useSettings().currency;
  if (!stay) return null;
  const folio = tabs.find(t => t.id === stay.folioTabId);
  const total = folio ? tabGrandTotal(folio.items, folio.discount) : 0;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 dark:bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md glass-strong rounded-3xl p-6 shadow-2xl space-y-4">
        <div>
          <h2 className="text-lg font-semibold">{stay.guestName} · Folio</h2>
          <p className="text-xs text-muted-foreground">{stay.roomName} · {stay.nights}n</p>
        </div>
        <div className="space-y-1.5 max-h-72 overflow-y-auto">
          {folio?.items.length === 0 && <p className="text-sm text-muted-foreground">No charges yet.</p>}
          {folio?.items.map(li => {
            const mods = modifiersSummary(li.modifiers);
            return (
              <div key={lineKey(li)} className="flex justify-between text-sm border-b border-border py-1.5 last:border-0">
                <span className="min-w-0">
                  <span className="truncate block">{li.qty}× {li.product.name}</span>
                  {mods && <span className="block text-[11px] text-muted-foreground/80 truncate">{mods}</span>}
                </span>
                <span className="tabular-nums">{cur}{fmtCur(lineEffectiveUnitPrice(li) * li.qty)}</span>
              </div>
            );
          })}
        </div>
        <div className="flex justify-between font-bold text-base pt-2 border-t border-border">
          <span>Total</span><span className="tabular-nums">{cur}{fmtCur(total)}</span>
        </div>
        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 h-10 rounded-2xl text-sm font-medium border border-border bg-white/50 dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/8 active:scale-95 transition-all cursor-pointer">Close</button>
          {folio && (
            <a href={`/receipt/${folio.id}`} target="_blank" rel="noopener noreferrer" className="flex-1 h-10 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all cursor-pointer flex items-center justify-center">
              Open in POS
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

const inputCls = 'w-full h-10 px-3 rounded-xl text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring';

function downscaleImage(file: File, maxEdge: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('decode'));
      img.onload = () => {
        const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) { reject(new Error('canvas')); return; }
        ctx.drawImage(img, 0, 0, w, h);
        const hasAlpha = file.type === 'image/png' || file.type === 'image/webp';
        resolve(canvas.toDataURL(hasAlpha ? 'image/png' : 'image/jpeg', quality));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</span>
      {children}
    </label>
  );
}
