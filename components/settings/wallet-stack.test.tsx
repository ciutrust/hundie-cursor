import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WalletStack, walletScrollDelta } from "@/components/settings/wallet-stack";
import type { EntityChip, WalletItem } from "@/lib/settings/wallet-mock";

const entities: EntityChip[] = [
  { id: "e-gbsl", name: "GBSL, LLC", slug: "gbsl" },
  { id: "e-personal", name: "Personal", slug: "personal" },
];

const creditItem: WalletItem = {
  id: "acct-amex",
  accountId: "ledger-amex",
  slug: "amex-alex-personal",
  displayName: "Amex Alex Personal",
  accountType: "credit_card",
  issuerParser: "amex",
  mixedUse: false,
  dateRules: [],
  defaultEntity: { id: "e-personal", name: "Personal", slug: "personal" },
  ledgerAccount: true,
  initialChipId: "e-personal",
  last4: "0005",
  expiry: "09/27",
  network: "amex",
  hasVault: true,
  kind: "card",
};

const bankItem: WalletItem = {
  id: "acct-checking",
  accountId: "ledger-checking",
  slug: "wf-gbsl-checking",
  displayName: "WF GBSL Checking",
  accountType: "checking",
  issuerParser: "wells_fargo",
  mixedUse: false,
  dateRules: [],
  defaultEntity: { id: "e-gbsl", name: "GBSL, LLC", slug: "gbsl" },
  ledgerAccount: true,
  initialChipId: "e-gbsl",
  last4: "2333",
  expiry: null,
  network: null,
  hasVault: true,
  kind: "bank",
};

describe("WalletStack", () => {
  test("collapsed strips name the account, last four, and entity without the full card", () => {
    const html = renderToStaticMarkup(
      <WalletStack
        items={[creditItem, bankItem]}
        entities={entities}
        classifiableEntities={entities}
        openCardId={null}
        unmaskedCardId={null}
        onOpenCard={() => undefined}
        onCloseCard={() => undefined}
        onToggleUnmask={() => undefined}
      />,
    );

    expect(html).toContain("Amex Alex Personal");
    expect(html).toContain("WF GBSL Checking");
    expect(html).toContain("0005");
    expect(html).toContain("2333");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Show back of");
  });

  test("scrolls an opened card up until it clears the bottom tab bar", () => {
    const delta = walletScrollDelta({
      top: 640,
      width: 358,
      viewportHeight: 844,
      headerBottom: 56,
      navHeight: 80,
    });
    const cardHeight = 358 / 1.586;
    expect(delta).toBeGreaterThan(0);
    expect(640 + cardHeight - delta).toBeLessThanOrEqual(844 - 80 - 16 + 0.01);
  });

  test("does not scroll when the opened card already fits", () => {
    expect(
      walletScrollDelta({
        top: 80,
        width: 358,
        viewportHeight: 844,
        headerBottom: 56,
        navHeight: 80,
      }),
    ).toBe(0);
  });
});
