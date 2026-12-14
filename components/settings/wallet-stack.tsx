"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { WalletCard } from "@/components/settings/wallet-card";
import {
  cardFaceClass,
  cardProduct,
  chipLabel,
  displayLast4,
  findEntity,
  type EntityChip,
  type WalletItem,
} from "@/lib/settings/wallet-mock";
import { cn } from "@/lib/utils";

type WalletStackProps = {
  items: WalletItem[];
  entities: EntityChip[];
  classifiableEntities: EntityChip[];
  openCardId: string | null;
  unmaskedCardId: string | null;
  onOpenCard: (cardId: string) => void;
  onCloseCard: () => void;
  onToggleUnmask: (cardId: string) => void;
};

/**
 * Apple Wallet-style stack for the phone Accounts page.
 * Collapsed rows show only the top strip. Opening one lifts that card and reveals the full card.
 */
export function WalletStack({
  items,
  entities,
  classifiableEntities,
  openCardId,
  unmaskedCardId,
  onOpenCard,
  onCloseCard,
  onToggleUnmask,
}: WalletStackProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<{ y: number; dragging: boolean } | null>(null);

  function collapse() {
    setExpandedId(null);
    onCloseCard();
  }

  useEffect(() => {
    if (!expandedId) return;
    function closeFromOutside() {
      setExpandedId(null);
      onCloseCard();
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeFromOutside();
    }
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) closeFromOutside();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [expandedId, onCloseCard]);

  function toggle(itemId: string) {
    if (expandedId === itemId) {
      collapse();
      return;
    }
    setExpandedId(itemId);
    onCloseCard();
    const button = rootRef.current?.querySelector<HTMLButtonElement>(`#wallet-strip-${CSS.escape(itemId)}`);
    const reduce =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    button?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }

  function onStripKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    const item = items[next];
    if (!item) return;
    rootRef.current?.querySelector<HTMLButtonElement>(`#wallet-strip-${CSS.escape(item.id)}`)?.focus();
  }

  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">No cards or accounts yet.</p>;
  }

  return (
    <div ref={rootRef} className="flex flex-col pb-4" role="list" aria-label="Wallet">
      {items.map((item, index) => {
        const open = expandedId === item.id;
        const previousOpen = index > 0 && items[index - 1]?.id === expandedId;
        const product = cardProduct(item);
        const entity = findEntity(entities, item.initialChipId);
        const detailId = `wallet-detail-${item.id}`;
        return (
          <div
            key={item.id}
            role="listitem"
            className={cn(
              "relative motion-safe:transition-[margin,transform] motion-safe:duration-300 motion-safe:ease-out",
              index > 0 && !open && !previousOpen && "-mt-3",
              open && "z-30 -translate-y-1 touch-none",
            )}
            style={{ zIndex: open ? 30 : index + 1 }}
            onPointerDown={(event) => {
              if (!open) return;
              swipeRef.current = { y: event.clientY, dragging: false };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const swipe = swipeRef.current;
              if (!swipe) return;
              if (Math.abs(event.clientY - swipe.y) > 10) swipe.dragging = true;
            }}
            onPointerUp={(event) => {
              const swipe = swipeRef.current;
              if (open && swipe && event.clientY - swipe.y > 48) {
                swipe.dragging = true;
                collapse();
              }
            }}
          >
            <button
              id={`wallet-strip-${item.id}`}
              type="button"
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => {
                if (swipeRef.current?.dragging) {
                  swipeRef.current = null;
                  return;
                }
                toggle(item.id);
              }}
              onKeyDown={(event) => onStripKeyDown(event, index)}
              className={cn(
                "flex h-16 w-full items-center gap-3 rounded-2xl px-4 text-left shadow-[0_10px_24px_-16px_rgba(0,0,0,0.7)]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                cardFaceClass(product),
                open && "rounded-b-none",
              )}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{item.displayName}</span>
              <span className="font-mono text-sm tracking-widest">{displayLast4(item.last4)}</span>
              <span className="shrink-0 rounded-full bg-black/35 px-2 py-0.5 text-[11px] font-medium text-white">
                {entity ? chipLabel(entity) : "Not tracked"}
              </span>
            </button>
            <div
              id={detailId}
              role="region"
              aria-label={`${item.displayName} details`}
              className={cn(
                "grid motion-safe:transition-[grid-template-rows] motion-safe:duration-300 motion-safe:ease-out",
                open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
              )}
            >
              <div className="overflow-hidden">
                {open ? (
                  <div className="rounded-b-2xl bg-card pb-2 pt-3">
                    <WalletCard
                      item={item}
                      entities={entities}
                      classifiableEntities={classifiableEntities}
                      flipped={openCardId === item.id}
                      onFlip={(next) => (next ? onOpenCard(item.id) : onCloseCard())}
                      secretsRevealed={unmaskedCardId === item.id}
                      onToggleUnmask={() => onToggleUnmask(item.id)}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
