"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import {
  entityChipOptions,
  nextUnmaskedCard,
  partitionWalletItems,
  unmaskedAfterOpeningCard,
  type EntityChip,
  type WalletItem,
} from "@/lib/settings/wallet-mock";
import { WalletAddDialog } from "@/components/settings/wallet-add-dialog";
import { WalletCard } from "@/components/settings/wallet-card";
import { WalletStack } from "@/components/settings/wallet-stack";
import { Button } from "@/components/ui/button";

type AccountWalletProps = {
  items: WalletItem[];
  entities: EntityChip[];
};

type WalletGroupKey = "cards" | "accounts";

export function AccountWallet({ items, entities }: AccountWalletProps) {
  const router = useRouter();
  const chips = useMemo(() => entityChipOptions(entities), [entities]);
  const [openCardId, setOpenCardId] = useState<string | null>(null);
  const [unmaskedCardId, setUnmaskedCardId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<WalletGroupKey, boolean>>({
    cards: true,
    accounts: true,
  });
  const { cards, accounts: bankAccounts } = useMemo(() => partitionWalletItems(items), [items]);
  const stackedItems = useMemo(() => [...cards, ...bankAccounts], [cards, bankAccounts]);

  function openCard(cardId: string) {
    setOpenCardId(cardId);
    setUnmaskedCardId((current) => unmaskedAfterOpeningCard(current, cardId));
  }

  const closeCard = useCallback(() => {
    setOpenCardId(null);
    setUnmaskedCardId(null);
  }, []);

  function toggleGroup(key: WalletGroupKey) {
    setOpenGroups((current) => ({ ...current, [key]: !current[key] }));
  }

  function renderGrid(groupItems: WalletItem[]) {
    return (
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
        {groupItems.map((item) => (
          <WalletCard
            key={item.id}
            item={item}
            entities={chips}
            classifiableEntities={entities}
            flipped={openCardId === item.id}
            onFlip={(open) => (open ? openCard(item.id) : closeCard())}
            secretsRevealed={unmaskedCardId === item.id}
            onToggleUnmask={() => setUnmaskedCardId((current) => nextUnmaskedCard(current, item.id))}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="order-2 flex justify-end lg:order-1">
        <Button onClick={() => setAddOpen(true)}>
          <Plus className="h-4 w-4" />
          Add
        </Button>
      </div>

      <div className="order-1 lg:hidden">
        <WalletStack
          items={stackedItems}
          entities={chips}
          classifiableEntities={entities}
          openCardId={openCardId}
          unmaskedCardId={unmaskedCardId}
          onOpenCard={openCard}
          onCloseCard={closeCard}
          onToggleUnmask={(cardId) => setUnmaskedCardId((current) => nextUnmaskedCard(current, cardId))}
        />
      </div>

      <div className="order-3 hidden space-y-10 lg:order-2 lg:block">
        {cards.length > 0 ? (
          <WalletGroup
            title="Cards"
            count={cards.length}
            open={openGroups.cards}
            onToggle={() => toggleGroup("cards")}
          >
            {renderGrid(cards)}
          </WalletGroup>
        ) : null}
        {bankAccounts.length > 0 ? (
          <WalletGroup
            title="Accounts"
            count={bankAccounts.length}
            open={openGroups.accounts}
            onToggle={() => toggleGroup("accounts")}
          >
            {renderGrid(bankAccounts)}
          </WalletGroup>
        ) : null}
      </div>

      <WalletAddDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdded={() => router.refresh()}
      />
    </div>
  );
}

function WalletGroup({
  title,
  count,
  open,
  onToggle,
  children,
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="-ml-1 flex w-full items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-muted/40"
      >
        {open ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        )}
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <span className="text-sm tabular-nums text-muted-foreground">{count}</span>
      </button>
      {open ? children : null}
    </section>
  );
}
