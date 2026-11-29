import { SignInForm } from "./sign-in-form";
import { LegalLinks } from "@/components/legal/legal-links";
import { AFTER_SIGN_IN } from "@/lib/auth/destinations";
import { enabledProviders } from "@/lib/auth/providers";
import { legalPagesOn } from "@/lib/marketing/flag";

export const metadata = { title: "Sign in — Sticks N Boulders" };

export default function SignInPage() {
  const form = (
    <SignInForm
      // Apple is built but hidden until the Services ID exists; see
      // docs/apple-signin.md, and lib/auth/providers.ts for why it is not
      // mandatory for a PWA.
      providers={enabledProviders({ appleSignIn: process.env.NEXT_PUBLIC_APPLE_SIGNIN })}
      destination={AFTER_SIGN_IN}
    />
  );
  // Branch here rather than only inside LegalLinks: with both legal flags
  // unset `<main>` keeps its single child, so the precached page is byte for
  // byte what it was (a `null` sibling still changes the RSC payload).
  return (
    <main className="flex min-h-dvh flex-col">
      {legalPagesOn() ? (
        <>
          {form}
          <LegalLinks className="py-6" />
        </>
      ) : (
        form
      )}
    </main>
  );
}
