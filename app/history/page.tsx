'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Search, Receipt, Coffee, Monitor, BedDouble, RotateCcw, Trash2, X, Printer, Tag, CreditCard, QrCode, Banknote, Star, Check, Pencil, UserPlus, UserCheck, ExternalLink } from 'lucide-react';
import { useSettings, useCurrentStaff, useCustomers } from '@/lib/hooks/useStore';
import { useTabsSince, daysAgoMidnightMs } from '@/lib/hooks/useTabsSince';
import {
  tabDiscountAmount, tabTax, tabGrandTotal, tabCardFee,
  tabRefundedAmount, lineUnitPrice, lineEffectiveUnitPrice, effectiveQty, modifiersSummary, CARD_FEE_RATE,
  formatTime, formatDate,
} from '@/lib/domain/tabs';
import { fmtCur } from '@/lib/format';
import { adoptTab, getStore } from '@/lib/store/store';
import { confirm } from '@/components/ui/confirm-dialog';
import { newId } from '@/lib/domain/id';
import { CustomerPicker } from '@/components/customers/CustomerPicker';
import type { Tab, TabType, PaymentMethod } from '@/lib/types';

const TYPE_ICON = { cafe: Coffee, desk: Monitor, room: BedDouble } as const;
const TYPE_COLOR: Record<TabType, string> = {
  cafe: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-400',
  desk: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400',
  room: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
};
const METHOD_ICON: Record<string, typeof CreditCard> = { card: CreditCard, qr: QrCode, cash: Banknote, room: BedDouble, split: CreditCard };
const METHOD_LABEL: Record<string, string> = { card: 'Card', qr: 'QR', cash: 'Cash', room: 'Room charge', split: 'Split (Cash + Card)' };

/** Group a tab's line items by section and return per-section subtotals. */
function catBreakdown(items: Tab['items']): { label: string; amount: number }[] {
  const map: Record<string, number> = {};
  for (const li of items) {
    const qty = effectiveQty(li);
    if (qty <= 0) continue;
    const cat = li.product.category === 'desks' ? 'CoWork'
      : li.product.category === 'rooms' ? 'Room'
      : 'Café';
    map[cat] = (map[cat] ?? 0) + lineEffectiveUnitPrice(li) * qty;
  }
  return Object.entries(map).map(([label, amount]) => ({ label, amount }));
}

function startOfDayKey(d: Date) {
  const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime();
}
function isToday(d: Date) { return startOfDayKey(d) === startOfDayKey(new Date()); }
function isYesterday(d: Date) {
  const y = new Date(); y.setDate(y.getDate() - 1);
  return startOfDayKey(d) === startOfDayKey(y);
}
function dayLabel(d: Date) {
  if (isToday(d)) return 'Today';
  if (isYesterday(d)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
}

function OrderDetailPanel({ tab, onClose, onDelete, onReopenInPOS, cur, isManager }: {
  tab: Tab; onClose: () => void; onDelete: (tab: Tab) => void; onReopenInPOS: (tab: Tab) => void; cur: string; isManager: boolean;
}) {
  const settings  = useSettings();
  const customers = useCustomers();

  // Edit state
  const [isEditing, setIsEditing]   = useState(false);
  const [editName, setEditName]     = useState(tab.customerName);
  const [editLabel, setEditLabel]   = useState(tab.label);
  const [editMethod, setEditMethod] = useState<PaymentMethod | ''>(tab.paymentMethod ?? '');
  const [editItems, setEditItems]   = useState(tab.items);
  const [editPaidAt, setEditPaidAt] = useState('');

  // Customer link state
  const [showLink, setShowLink]             = useState(false);
  const [linkName, setLinkName]             = useState('');
  const [linkCustomerId, setLinkCustomerId] = useState<string | undefined>(undefined);

  const taxRate    = settings.taxEnabled === false ? 0 : settings.taxRate;
  const displayItems = isEditing ? editItems : tab.items;
  const subtotal   = displayItems.reduce((s, li) => s + lineUnitPrice(li) * Math.max(0, li.qty - (li.refundedQty ?? 0)), 0);
  const lineDiscountTotal = displayItems.reduce((s, li) => {
    const saving = lineUnitPrice(li) - lineEffectiveUnitPrice(li);
    return s + saving * Math.max(0, li.qty - (li.refundedQty ?? 0));
  }, 0);
  const discount   = tabDiscountAmount(displayItems, tab.discount);
  const tax        = tabTax(displayItems, tab.discount, taxRate);
  const baseTotal  = tabGrandTotal(displayItems, tab.discount, taxRate);
  const isCard     = (isEditing ? editMethod : tab.paymentMethod) === 'card';
  const cardFee    = isCard ? tabCardFee(tab.items, tab.discount, taxRate) : 0;
  const total      = baseTotal + cardFee;
  const refunded   = tabRefundedAmount(tab);
  const customer   = customers.find(c => c.id === tab.customerId);
  const TypeIcon   = TYPE_ICON[tab.type];
  const MethodIcon = tab.paymentMethod ? (METHOD_ICON[tab.paymentMethod] ?? Receipt) : Receipt;

  function toDatetimeLocal(d: Date | string | undefined): string {
    if (!d) return '';
    const dt = new Date(d);
    // Format as YYYY-MM-DDTHH:mm in local time
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  }

  function saveEdit() {
    if (!editName.trim()) return;
    if (editItems.length === 0) return;
    const paidAt = editPaidAt ? new Date(editPaidAt) : tab.paidAt;
    // Use paidAt as the shift reference (not openedAt) so the delta reflects
    // how many days the order is being moved, regardless of prior edits.
    let openedAt: Date | string = tab.openedAt;
    let bookingEndsAt = tab.bookingEndsAt;
    if (editPaidAt && tab.paidAt) {
      const delta = new Date(editPaidAt).getTime() - new Date(tab.paidAt as unknown as string).getTime();
      if (delta !== 0) {
        openedAt = new Date(new Date(tab.openedAt as unknown as string).getTime() + delta);
        if (tab.bookingEndsAt) {
          bookingEndsAt = new Date(new Date(tab.bookingEndsAt as unknown as string).getTime() + delta);
        }
      }
    }
    adoptTab(tab);
    getStore().tabs.set(prev => prev.map(t => t.id === tab.id ? {
      ...t,
      customerName:   editName.trim(),
      label:          editLabel.trim() || t.label,
      paymentMethod:  (editMethod as PaymentMethod) || t.paymentMethod,
      items:          editItems,
      paidAt,
      openedAt,
      ...(bookingEndsAt !== tab.bookingEndsAt ? { bookingEndsAt } : {}),
    } : t));
    setIsEditing(false);
  }

  function startEdit() {
    setEditName(tab.customerName);
    setEditLabel(tab.label);
    setEditMethod(tab.paymentMethod ?? '');
    setEditItems(tab.items);
    setEditPaidAt(toDatetimeLocal(tab.paidAt));
    setIsEditing(true);
  }

  function setItemQty(id: string | undefined, delta: number) {
    if (!id) return;
    setEditItems(prev => prev.map(li => {
      if (li.id !== id) return li;
      const min = Math.max(1, li.refundedQty ?? 0);
      return { ...li, qty: Math.max(min, li.qty + delta) };
    }));
  }

  function removeItem(id: string | undefined) {
    if (!id) return;
    setEditItems(prev => prev.filter(li => li.id !== id));
  }

  function confirmLink() {
    const name = linkName.trim() || tab.customerName;
    if (linkCustomerId) {
      // Link to existing customer
      adoptTab(tab);
      getStore().tabs.set(prev => prev.map(t => t.id === tab.id ? { ...t, customerId: linkCustomerId, customerName: customers.find(c => c.id === linkCustomerId)?.name ?? t.customerName } : t));
    } else {
      // Create a new customer from tab data
      const id = newId('cust');
      getStore().customers.set(prev => [...prev, { id, name, createdAt: new Date() }]);
      adoptTab(tab);
      getStore().tabs.set(prev => prev.map(t => t.id === tab.id ? { ...t, customerId: id, customerName: name } : t));
    }
    setShowLink(false);
    setLinkName('');
    setLinkCustomerId(undefined);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 dark:bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md bg-background rounded-3xl shadow-2xl border border-border flex flex-col max-h-[90vh]">

        {/* Header */}
        <div className="flex items-start justify-between p-6 pb-4 border-b border-border shrink-0">
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <span className={`flex items-center justify-center w-10 h-10 rounded-xl shrink-0 ${TYPE_COLOR[tab.type]}`}>
              <TypeIcon size={18} strokeWidth={2} />
            </span>
            {isEditing ? (
              <div className="flex flex-col gap-1.5 flex-1 min-w-0">
                <input
                  autoFocus
                  value={editName}
                  onChange={e => setEditName(e.target.value)}
                  className="h-8 px-2.5 rounded-lg text-sm font-semibold border border-border bg-background focus:outline-none focus:ring-2 focus:ring-ring"
                  placeholder="Customer name"
                />
                <input
                  value={editLabel}
                  onChange={e => setEditLabel(e.target.value)}
                  className="h-7 px-2.5 rounded-lg text-xs border border-border bg-background focus:outline-none focus:ring-2 focus:ring-ring text-muted-foreground"
                  placeholder="Label"
                />
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-1.5">
                  <h2 className="text-base font-semibold">{tab.customerName}</h2>
                  {customer?.vip && <Star size={13} className="text-amber-400 fill-amber-400 shrink-0" />}
                </div>
                <p className="text-sm text-muted-foreground">{tab.label}</p>
              </div>
            )}
          </div>
          <button onClick={onClose} className="flex items-center justify-center w-8 h-8 rounded-xl text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer ml-2 shrink-0">
            <X size={16} />
          </button>
        </div>

        {/* Body — scrollable */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">

          {/* Customer info */}
          {customer && (
            <section className="rounded-2xl border border-border bg-black/2 dark:bg-white/3 p-4 space-y-1.5 text-sm">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">Customer</p>
              <div className="flex items-center gap-2">
                <span className="font-medium">{customer.name}</span>
                {customer.vip && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">VIP</span>}
              </div>
              {customer.email && <p className="text-muted-foreground">{customer.email}</p>}
              {customer.phone && <p className="text-muted-foreground">{customer.phone}</p>}
              {customer.jobRole && <p className="text-muted-foreground">{customer.jobRole}</p>}
            </section>
          )}

          {/* Order meta */}
          <section className="space-y-1 text-sm">
            {isEditing ? (
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Date &amp; Time</span>
                <input
                  type="datetime-local"
                  value={editPaidAt}
                  onChange={e => setEditPaidAt(e.target.value)}
                  className="h-7 px-2 rounded-lg text-xs border border-border bg-background focus:outline-none focus:ring-2 focus:ring-ring tabular-nums"
                />
              </div>
            ) : (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Date</span>
                  <span>{tab.paidAt ? formatDate(tab.paidAt) : '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Time</span>
                  <span>{tab.paidAt ? formatTime(tab.paidAt) : '—'}</span>
                </div>
              </>
            )}
            {isEditing ? (
              <div className="flex justify-between items-center pt-1">
                <span className="text-muted-foreground">Payment</span>
                <div className="flex gap-1">
                  {(['card', 'qr', 'cash', 'room', 'split'] as PaymentMethod[]).map(m => (
                    <button
                      key={m}
                      onClick={() => setEditMethod(m)}
                      className={`h-6 px-2 rounded-md text-[11px] font-medium transition-all cursor-pointer ${editMethod === m ? 'bg-primary text-primary-foreground' : 'bg-black/5 dark:bg-white/10 text-muted-foreground hover:text-foreground'}`}
                    >
                      {METHOD_LABEL[m]}
                    </button>
                  ))}
                </div>
              </div>
            ) : tab.paymentMethod ? (
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Payment</span>
                <span className="flex items-center gap-1.5">
                  <MethodIcon size={13} className="text-muted-foreground" />
                  {METHOD_LABEL[tab.paymentMethod] ?? tab.paymentMethod}
                </span>
              </div>
            ) : null}
            {tab.status === 'refunded' && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Status</span>
                <span className="text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1"><RotateCcw size={12} /> Refunded</span>
              </div>
            )}
          </section>

          {/* Link to customer */}
          {isManager && !tab.customerId && (
            <section className="rounded-2xl border border-dashed border-border p-4">
              {showLink ? (
                <div className="space-y-3">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Link to Customer</p>
                  <CustomerPicker
                    value={linkName}
                    customerId={linkCustomerId}
                    onChange={(name, id) => { setLinkName(name); setLinkCustomerId(id); }}
                    placeholder="Search or create customer…"
                    autoFocus
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={confirmLink}
                      disabled={!linkName.trim() && !linkCustomerId}
                      className="flex-1 h-8 rounded-xl text-xs font-semibold bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40 transition-opacity cursor-pointer"
                    >
                      {linkCustomerId ? 'Link Customer' : 'Create & Link'}
                    </button>
                    <button
                      onClick={() => { setShowLink(false); setLinkName(''); setLinkCustomerId(undefined); }}
                      className="h-8 px-3 rounded-xl text-xs text-muted-foreground hover:text-foreground border border-border cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => { setShowLink(true); setLinkName(tab.customerName); }}
                  className="w-full flex items-center justify-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <UserPlus size={13} />
                  Link to customer profile
                </button>
              )}
            </section>
          )}
          {isManager && tab.customerId && !customer && (
            <section className="rounded-2xl border border-dashed border-border p-4">
              <button
                onClick={() => { setShowLink(true); setLinkName(tab.customerName); }}
                className="w-full flex items-center justify-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <UserCheck size={13} />
                Re-link customer profile
              </button>
            </section>
          )}

          {/* Line items */}
          <section>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Items</p>
              {isEditing && <p className="text-[10px] text-muted-foreground">Adjust qty or remove items</p>}
            </div>
            <div className="rounded-2xl border border-border overflow-hidden divide-y divide-border">
              {displayItems.map((li, i) => {
                const qty  = effectiveQty(li);
                const unit = lineEffectiveUnitPrice(li);
                const mods = modifiersSummary(li.modifiers);
                const canRemove = !li.refundedQty || li.refundedQty === 0;
                return (
                  <div key={li.id ?? i} className="flex items-start gap-3 px-4 py-3">
                    {isEditing ? (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setItemQty(li.id, -1)}
                          disabled={li.qty <= Math.max(1, li.refundedQty ?? 0)}
                          className="w-6 h-6 rounded-md flex items-center justify-center border border-border text-muted-foreground hover:text-foreground hover:bg-black/5 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed transition-colors text-sm font-bold leading-none"
                        >−</button>
                        <span className="text-sm tabular-nums w-5 text-center">{li.qty}</span>
                        <button
                          type="button"
                          onClick={() => setItemQty(li.id, 1)}
                          className="w-6 h-6 rounded-md flex items-center justify-center border border-border text-muted-foreground hover:text-foreground hover:bg-black/5 cursor-pointer transition-colors text-sm font-bold leading-none"
                        >+</button>
                      </div>
                    ) : (
                      <span className="text-sm text-muted-foreground tabular-nums w-5 shrink-0">{qty}×</span>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium">{li.product.name}</p>
                      {mods && <p className="text-xs text-muted-foreground">{mods}</p>}
                      {li.note && <p className="text-xs text-muted-foreground italic">{li.note}</p>}
                      {(li.refundedQty ?? 0) > 0 && (
                        <p className="text-xs text-rose-500">refunded ×{li.refundedQty}</p>
                      )}
                    </div>
                    {isEditing ? (
                      <button
                        type="button"
                        onClick={() => canRemove && removeItem(li.id)}
                        disabled={!canRemove}
                        title={canRemove ? 'Remove item' : 'Cannot remove refunded item'}
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors shrink-0"
                      >
                        <Trash2 size={13} />
                      </button>
                    ) : (
                      <span className="text-sm tabular-nums shrink-0">{cur}{fmtCur(unit * qty)}</span>
                    )}
                  </div>
                );
              })}
            </div>
            {isEditing && editItems.length === 0 && (
              <p className="text-xs text-rose-500 mt-2 text-center">At least one item is required</p>
            )}
          </section>

          {/* Totals */}
          <section className="space-y-1.5 text-sm border-t border-border pt-4">
            <div className="flex justify-between text-muted-foreground">
              <span>Subtotal</span>
              <span className="tabular-nums">{cur}{fmtCur(subtotal)}</span>
            </div>
            {lineDiscountTotal > 0 && (
              <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                <span className="flex items-center gap-1">
                  <Tag size={11} strokeWidth={2} />
                  Item discounts
                </span>
                <span className="tabular-nums">−{cur}{fmtCur(lineDiscountTotal)}</span>
              </div>
            )}
            {discount > 0 && (
              <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                <span className="flex items-center gap-1">
                  <Tag size={11} strokeWidth={2} />
                  {tab.discount!.type === 'pct' ? `Discount (${tab.discount!.value}%)` : 'Discount'}
                </span>
                <span className="tabular-nums">−{cur}{fmtCur(discount)}</span>
              </div>
            )}
            {settings.taxEnabled !== false && (
              <div className="flex justify-between text-muted-foreground">
                <span>{settings.taxLabel} ({Math.round(settings.taxRate * 100)}%)</span>
                <span className="tabular-nums">{cur}{fmtCur(tax)}</span>
              </div>
            )}
            {isCard && (
              <div className="flex justify-between text-amber-600 dark:text-amber-400">
                <span>Card fee ({Math.round(CARD_FEE_RATE * 100)}%)</span>
                <span className="tabular-nums">+{cur}{fmtCur(cardFee)}</span>
              </div>
            )}
            <div className="flex justify-between font-bold text-base pt-1 border-t border-border">
              <span>Total</span>
              <span className="tabular-nums">{cur}{fmtCur(total)}</span>
            </div>
            {refunded > 0 && (
              <div className="flex justify-between text-rose-600 dark:text-rose-400">
                <span>Refunded</span>
                <span className="tabular-nums">−{cur}{fmtCur(refunded)}</span>
              </div>
            )}
          </section>
        </div>

        {/* Footer actions */}
        <div className="p-4 border-t border-border flex gap-2 shrink-0">
          {isEditing ? (
            <>
              <button
                onClick={() => setIsEditing(false)}
                className="flex items-center justify-center w-10 h-10 rounded-xl border border-border text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                title="Cancel edit"
              >
                <X size={15} />
              </button>
              <button
                onClick={saveEdit}
                disabled={!editName.trim()}
                className="flex-1 h-10 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <Check size={15} strokeWidth={2.5} />
                Save Changes
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => onDelete(tab)}
                className="flex items-center justify-center w-10 h-10 rounded-xl border border-border text-muted-foreground hover:text-rose-600 hover:border-rose-300 dark:hover:border-rose-700 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors cursor-pointer shrink-0"
                title="Delete order"
              >
                <Trash2 size={15} />
              </button>
              {isManager && (
                <button
                  onClick={startEdit}
                  className="flex items-center justify-center w-10 h-10 rounded-xl border border-border text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                  title="Edit order"
                >
                  <Pencil size={15} />
                </button>
              )}
              {isManager && (
                <button
                  onClick={() => onReopenInPOS(tab)}
                  className="flex items-center justify-center w-10 h-10 rounded-xl border border-border text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                  title="Reopen in POS to add items"
                >
                  <ExternalLink size={15} />
                </button>
              )}
              <a
                href={`/receipt/${tab.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 h-10 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all flex items-center justify-center gap-2"
              >
                <Printer size={15} strokeWidth={2} />
                Print Receipt
              </a>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function HistoryPage() {
  const me           = useCurrentStaff();
  // Older tabs come from the archive on demand, 30 days at a time.
  const [historyDays, setHistoryDays] = useState(30);
  const { tabs, loading: historyLoading } = useTabsSince(daysAgoMidnightMs(historyDays));
  const cur          = useSettings().currency;
  const router       = useRouter();
  const searchParams = useSearchParams();
  const [query, setQuery]           = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | TabType>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId ? tabs.find(t => t.id === selectedId) ?? null : null;

  /* Auto-select a tab when arriving from the calendar via ?tabId= */
  useEffect(() => {
    const id = searchParams.get('tabId');
    if (!id || tabs.length === 0) return;
    if (tabs.find(t => t.id === id)) setSelectedId(id);
  }, [searchParams, tabs]);
  function toggleReceived(tab: Tab) {
    adoptTab(tab);
    getStore().tabs.set(prev =>
      prev.map(t => t.id === tab.id ? { ...t, paymentReceived: !t.paymentReceived } : t)
    );
  }

  if (me?.role !== 'manager') {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground">
        <p className="text-sm">Manager access required.</p>
      </div>
    );
  }

  async function deleteTab(tab: Tab) {
    const ok = await confirm({
      title: 'Delete this order?',
      message: `${tab.customerName} · ${tab.label}. This permanently removes the tab and its receipt. This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    adoptTab(tab);
    getStore().tabs.set(prev => prev.filter(t => t.id !== tab.id));
    if (selectedId === tab.id) setSelectedId(null);
  }

  async function reopenInPOS(tab: Tab) {
    const ok = await confirm({
      title: 'Reopen in POS?',
      message: `This will move "${tab.customerName} · ${tab.label}" back to Open Tabs so you can add or change items. You'll need to re-process payment when done.`,
      confirmLabel: 'Reopen',
    });
    if (!ok) return;
    adoptTab(tab);
    getStore().tabs.set(prev => prev.map(t => t.id === tab.id ? {
      ...t,
      status: 'open',
      paidAt: undefined,
      paymentMethod: undefined,
      partialPayments: undefined,
      paymentReceived: false,
    } : t));
    setSelectedId(null);
    router.push(`/?tabId=${tab.id}`);
  }

  const { groups, totals } = useMemo(() => {
    const past = tabs
      .filter(t => (t.status === 'paid' || t.status === 'refunded') && t.paidAt)
      .filter(t => typeFilter === 'all' || t.type === typeFilter)
      .filter(t => {
        if (!query.trim()) return true;
        const q = query.trim().toLowerCase();
        return t.customerName.toLowerCase().includes(q)
            || t.label.toLowerCase().includes(q)
            || t.items.some(li => li.product.name.toLowerCase().includes(q));
      })
      .sort((a, b) => +new Date(b.paidAt!) - +new Date(a.paidAt!));

    const map = new Map<number, Tab[]>();
    let revenue = 0; let refunds = 0;
    for (const t of past) {
      revenue += tabGrandTotal(t.items, t.discount);
      refunds += tabRefundedAmount(t);
      const key = startOfDayKey(new Date(t.paidAt!));
      const list = map.get(key) ?? [];
      list.push(t);
      map.set(key, list);
    }
    const groups = Array.from(map.entries())
      .sort((a, b) => b[0] - a[0])
      .map(([key, items]) => ({ key, date: new Date(key), items }));

    return { groups, totals: { count: past.length, revenue, refunds } };
  }, [tabs, query, typeFilter]);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <header className="flex items-center justify-between gap-4 px-6 py-4 border-b border-border glass-strong">
        <div>
          <h1 className="text-lg font-semibold">Order History</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {totals.count} order{totals.count === 1 ? '' : 's'} · {cur}{fmtCur(totals.revenue - totals.refunds)} net
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search name, label or item"
              className="h-9 pl-8 pr-3 rounded-xl text-sm bg-white/50 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring w-64"
            />
          </div>
          <div className="flex gap-1 p-1 rounded-xl bg-black/5 dark:bg-white/5">
            {(['all', 'cafe', 'desk', 'room'] as const).map(f => (
              <button
                key={f}
                onClick={() => setTypeFilter(f)}
                className={`h-7 px-3 rounded-lg text-xs font-medium transition-all cursor-pointer capitalize ${typeFilter === f ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {f === 'desk' ? 'CoWorking' : f === 'room' ? 'Rooms' : f === 'cafe' ? 'Cafe' : 'All'}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {groups.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center py-16">
            <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-black/5 dark:bg-white/5 mb-3">
              <Receipt size={24} strokeWidth={1.5} className="text-muted-foreground" />
            </div>
            <p className="text-sm font-medium text-muted-foreground">No past orders</p>
            <p className="text-xs text-muted-foreground mt-1">Settled tabs will appear here.</p>
          </div>
        ) : groups.map(group => {
          const dayTotal = group.items.reduce((s, t) => s + tabGrandTotal(t.items, t.discount), 0);
          const dayRefunds = group.items.reduce((s, t) => s + tabRefundedAmount(t), 0);
          return (
            <section key={group.key}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold">{dayLabel(group.date)}</h2>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {group.items.length} · {cur}{fmtCur(dayTotal - dayRefunds)}
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-white/50 dark:bg-white/3 divide-y divide-border overflow-hidden">
                {group.items.map(tab => {
                  const Icon    = TYPE_ICON[tab.type];
                  const total   = tabGrandTotal(tab.items, tab.discount);
                  const refunded = tabRefundedAmount(tab);
                  const time    = new Date(tab.paidAt!).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
                  const itemCount = tab.items.reduce((s, li) => s + li.qty, 0);
                  return (
                    <div
                      key={tab.id}
                      className={`flex items-center gap-3 px-4 py-3 transition-colors ${
                        tab.paymentReceived
                          ? 'bg-emerald-50 dark:bg-emerald-900/15'
                          : 'hover:bg-black/3 dark:hover:bg-white/5'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(tab.id)}
                        className="flex-1 flex items-center gap-3 text-left cursor-pointer min-w-0"
                      >
                        <span className={`flex items-center justify-center w-8 h-8 rounded-lg shrink-0 ${TYPE_COLOR[tab.type]}`}>
                          <Icon size={14} strokeWidth={2} />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-medium truncate">{tab.customerName}</p>
                            <span className="text-xs text-muted-foreground">· {tab.label}</span>
                            {tab.status === 'refunded' && (
                              <span className="flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400">
                                <RotateCcw size={9} /> REFUNDED
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground truncate">
                            {time} · {itemCount} item{itemCount === 1 ? '' : 's'}
                            {tab.paymentMethod && ` · ${METHOD_LABEL[tab.paymentMethod] ?? tab.paymentMethod}`}
                          </p>
                        </div>
                        <div className="text-right shrink-0 mr-3">
                          <p className="text-sm font-semibold tabular-nums">{cur}{fmtCur(total)}</p>
                          {refunded > 0 && (
                            <p className="text-xs text-rose-600 dark:text-rose-400 tabular-nums">−{cur}{fmtCur(refunded)}</p>
                          )}
                          {(() => {
                            const breakdown = catBreakdown(tab.items);
                            if (breakdown.length <= 1) return null;
                            return (
                              <p className="text-[10px] text-muted-foreground tabular-nums mt-0.5">
                                {breakdown.map(({ label, amount }, i) => (
                                  <span key={label}>{i > 0 && ' · '}{label} {cur}{fmtCur(amount)}</span>
                                ))}
                              </p>
                            );
                          })()}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleReceived(tab)}
                        title={tab.paymentReceived ? 'Payment received' : 'Mark payment received'}
                        className={`shrink-0 w-6 h-6 rounded-md border-2 flex items-center justify-center transition-colors cursor-pointer ${
                          tab.paymentReceived
                            ? 'bg-emerald-500 border-emerald-500 text-white'
                            : 'border-border text-transparent hover:border-emerald-400'
                        }`}
                      >
                        <Check size={12} strokeWidth={3} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
        <div className="flex flex-col items-center gap-2 pt-2 pb-6">
          <p className="text-xs text-muted-foreground">
            {historyLoading ? 'Loading older orders…' : `Showing the last ${historyDays} days`}
          </p>
          <button
            onClick={() => setHistoryDays(d => d + 30)}
            disabled={historyLoading}
            data-testid="history-load-older"
            className="h-8 px-4 rounded-lg border border-border text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50 cursor-pointer"
          >
            Load 30 more days
          </button>
        </div>
      </div>

      {selected && (
        <OrderDetailPanel
          tab={selected}
          cur={cur}
          isManager={me?.role === 'manager'}
          onClose={() => setSelectedId(null)}
          onDelete={async (tab) => { await deleteTab(tab); }}
          onReopenInPOS={reopenInPOS}
        />
      )}
    </div>
  );
}
