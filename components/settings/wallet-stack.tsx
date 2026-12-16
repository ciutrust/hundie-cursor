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

/** Matches WalletCard's aspect-[1.586/1]: height = width / aspect. */
export const WALLET_CARD_ASPECT = 1.586;
const STRIP_HEIGHT = "4rem";
const OPEN_EASE = "cubic-bezier(0.22,1,0.36,1)";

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
 * How far to scroll so an opened card clears the sticky header and the bottom tab bar.
 * Positive scrolls down. Zero means the card already fits.
 */
export function walletScrollDelta(input: {
  top: number;
  width: number;
  viewportHeight: number;
  headerBottom: number;
  navHeight: number;
  gap?: number;
}): number {
  const gap = input.gap ?? 16;
  const finalBottom = input.top + input.width / WALLET_CARD_ASPECT;
  const limit = input.viewportHeight - input.navHeight - gap;
  const minTop = input.headerBottom + 8;
  let delta = 0;
  if (finalBottom > limit) delta = finalBottom - limit;
  if (input.top - delta < minTop) delta = input.top - minTop;
  return Math.abs(delta) > 1 ? delta : 0;
}

/**
 * Phone wallet. A collapsed row is only the top strip. Opening grows that same box into the
 * full card: the strip text fades out while the card art fades in. Closing reverses it.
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
  const [mountedId, setMountedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<{ y: number; dragging: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  function collapse() {
    setExpandedId(null);
    onCloseCard();
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setMountedId(null);
    }
  }

  useEffect(() => {
    if (!expandedId) return;
    function closeFromOutside() {
      setExpandedId(null);
      onCloseCard();
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setMountedId(null);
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

  useEffect(() => {
    if (expandedId || !mountedId) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = document.getElementById(`wallet-item-${mountedId}`);
    if (!el) return;
    const timeout = window.setTimeout(() => setMountedId(null), 600);
    function onEnd(event: TransitionEvent) {
      if (event.propertyName !== "height") return;
      setMountedId(null);
    }
    el.addEventListener("transitionend", onEnd);
    return () => {
      window.clearTimeout(timeout);
      el.removeEventListener("transitionend", onEnd);
    };
  }, [expandedId, mountedId]);

  useEffect(() => {
    if (!expandedId) return;
    const el = document.getElementById(`wallet-item-${expandedId}`);
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rect = el.getBoundingClientRect();
    const nav = document.querySelector("nav[aria-label='Primary']");
    const header = document.querySelector("header");
    const delta = walletScrollDelta({
      top: rect.top,
      width: rect.width,
      viewportHeight: window.innerHeight,
      headerBottom: header?.getBoundingClientRect().bottom ?? 0,
      navHeight: nav?.getBoundingClientRect().height ?? 0,
    });
    if (delta !== 0) {
      window.scrollBy({ top: delta, behavior: reduce ? "auto" : "smooth" });
    }
  }, [expandedId]);

  function toggle(itemId: string) {
    if (expandedId === itemId) {
      collapse();
      return;
    }
    setMountedId(itemId);
    setExpandedId(itemId);
    onCloseCard();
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
    <div ref={rootRef} className="@container flex flex-col pb-4" role="list" aria-label="Wallet">
      {items.map((item, index) => {
        const open = expandedId === item.id;
        const showCard = mountedId === item.id;
        const previousOpen = index > 0 && items[index - 1]?.id === expandedId;
        const tucked = index > 0 && !open && !previousOpen;
        const product = cardProduct(item);
        const entity = findEntity(entities, item.initialChipId);
        const detailId = `wallet-detail-${item.id}`;
        return (
          <div
            key={item.id}
            id={`wallet-item-${item.id}`}
            role="listitem"
            className={cn(
              "relative overflow-hidden rounded-[1.35rem] shadow-[0_10px_24px_-16px_rgba(0,0,0,0.7)]",
              "scroll-mt-16 scroll-mb-[calc(5rem+env(safe-area-inset-bottom))]",
              "motion-safe:transition-[height,margin-top] motion-safe:duration-500",
              tucked && "-mt-3",
              open && "z-30 touch-none",
            )}
            style={{
              height: open ? `calc(100cqw / ${WALLET_CARD_ASPECT})` : STRIP_HEIGHT,
              zIndex: open ? 30 : index + 1,
              transitionTimingFunction: OPEN_EASE,
            }}
            onPointerDown={(event) => {
              if (!open) return;
              swipeRef.current = { y: event.clientY, dragging: false };
            }}
            onPointerMove={(event) => {
              const swipe = swipeRef.current;
              if (!open || !swipe) return;
              if (event.clientY - swipe.y > 12) {
                swipe.dragging = true;
                event.currentTarget.setPointerCapture(event.pointerId);
              }
            }}
            onPointerUp={(event) => {
              const swipe = swipeRef.current;
              if (open && swipe?.dragging && event.clientY - swipe.y > 48) {
                suppressClickRef.current = true;
                collapse();
              }
            }}
            onClickCapture={(event) => {
              if (!suppressClickRef.current) return;
              suppressClickRef.current = false;
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <div
              id={detailId}
              role="region"
              aria-label={`${item.displayName} details`}
              inert={showCard && open ? undefined : true}
              aria-hidden={!open}
              className={cn(
                "motion-safe:transition-opacity motion-safe:duration-300",
                open ? "opacity-100" : "pointer-events-none opacity-0",
              )}
            >
              {showCard ? (
                <WalletCard
                  item={item}
                  entities={entities}
                  classifiableEntities={classifiableEntities}
                  flipped={openCardId === item.id}
                  onFlip={(next) => (next ? onOpenCard(item.id) : onCloseCard())}
                  secretsRevealed={unmaskedCardId === item.id}
                  onToggleUnmask={() => onToggleUnmask(item.id)}
                />
              ) : null}
            </div>
            <button
              id={`wallet-strip-${item.id}`}
              type="button"
              aria-expanded={open}
              aria-controls={detailId}
              aria-label={open ? `Collapse ${item.displayName}` : undefined}
              onClick={() => toggle(item.id)}
              onKeyDown={(event) => onStripKeyDown(event, index)}
              className={cn(
                "absolute inset-x-0 top-0 z-10 flex h-16 w-full items-center gap-3 px-4 text-left",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                "motion-safe:transition-opacity motion-safe:duration-300",
                cardFaceClass(product),
                open ? "pointer-events-none opacity-0 focus-visible:opacity-100" : "opacity-100",
              )}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{item.displayName}</span>
              <span className="font-mono text-sm tracking-widest">{displayLast4(item.last4)}</span>
              <span className="shrink-0 rounded-full bg-black/35 px-2 py-0.5 text-[11px] font-medium text-white">
                {entity ? chipLabel(entity) : "Not tracked"}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
