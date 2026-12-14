import Link from "next/link";
import { AccountWallet } from "@/components/settings/account-wallet";
import { getClassifiableEntities } from "@/lib/queries/review";
import { getWalletItems } from "@/lib/queries/wallet";

export default async function AccountSettingsPage() {
  const [items, entities] = await Promise.all([getWalletItems(), getClassifiableEntities()]);

  return (
    <div className="flex flex-col gap-6">
      <div className="order-1 lg:order-2">
        <AccountWallet items={items} entities={entities} />
      </div>
      <div className="order-2 space-y-1 lg:order-1">
        <p className="hidden text-sm font-medium text-primary lg:block">Settings</p>
        <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">Accounts</h1>
        <p className="max-w-2xl text-sm text-muted-foreground lg:hidden">
          Tap a card to open it. Tap the strip again, swipe down, or tap outside to close it.
        </p>
        <p className="hidden max-w-2xl text-sm text-muted-foreground lg:block">
          Front shows the last four digits and entity. Flip, then click a number to reveal card number, expiration, and
          CVV (or routing and account). Edit saves to the encrypted vault. Add a card or account as untracked (wallet
          only); link it under{" "}
          <Link href="/settings/connections" className="font-medium text-foreground underline-offset-4 hover:underline">
            Connections
          </Link>
          . QuickBooks names live on{" "}
          <Link href="/settings/qbo-link" className="font-medium text-foreground underline-offset-4 hover:underline">
            QBO Link
          </Link>
          .
        </p>
      </div>
    </div>
  );
}
