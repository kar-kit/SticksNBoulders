# Sign in with Apple

Everything on the app's side is built. The button is hidden until
`NEXT_PUBLIC_APPLE_SIGNIN=on` is set at build time. What is left is Apple's
side and Appwrite's console, both of which need Joey's accounts.

Nothing in this file is a secret. The private key, once it exists, goes into
the Appwrite console and nowhere else: not this repo, not `.env*`, not Vercel.

## Does it work for a PWA?

- [Fact] Apple supports Sign in with Apple on websites through a Services ID
  with domains and return URLs ([Configure Sign in with Apple for the web](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web/)).
  A PWA is a website, so this is the route. No App Store submission is involved.
- [Fact] Appwrite 1.9.6 ships an `apple` OAuth provider (marked beta) that uses
  Apple's web flow with `response_mode=form_post` and requests the `name` and
  `email` scopes (`src/Appwrite/Auth/OAuth2/Apple.php` and
  `app/config/oAuthProviders.php` at tag 1.9.6).
- [Fact] Our code uses `createOAuth2Token` for every provider, so Apple gets the
  same cross-domain fix as Google: no third-party cookie is involved
  (`lib/auth/session.ts`, `lib/auth/oauth.ts`).
- [Unverified] In an installed iOS home-screen app, the round trip to Apple and
  back to `appwrite.jp-homelab.work` should open in an in-app browser sheet and
  return to the app when it reaches `/sign-in/callback`. If iOS instead finishes
  in Safari, the session lands in Safari's storage, not the app's. Item 7 of the
  test checklist settles it.
- [Inference] Apple is optional here. App Store Review Guideline 4.8 applies to
  store-distributed apps, and this is a PWA.

## What to create, in order

### 1. Apple Developer Program membership

Enrol at [developer.apple.com/programs/enroll](https://developer.apple.com/programs/enroll/).
[Fact] Apple's page says: "The Apple Developer Program is 99 USD per
membership year. Prices may vary by region and are listed in local currency
during the enrollment process." [Unverified] the UK price shown at checkout.

Individual enrolment is enough. [Fact] Individuals can register up to 10
website URLs on a Services ID (same Apple page as above).

### 2. Team ID

Apple Developer account, **Membership details**. Ten characters. Not secret,
but keep it with the other values for step 6.

### 3. App ID (the "primary App ID")

[Fact] Apple requires a primary App ID with Sign in with Apple enabled before a
Services ID can use it.

Certificates, Identifiers & Profiles, **Identifiers**, **+**, **App IDs**, type
**App**:

- Description: `Sticks N Boulders`
- Bundle ID (explicit): `uk.co.sticksnboulders.app` (any reverse-domain string
  you own works; it is never shipped as an app)
- Capabilities: tick **Sign in with Apple**, leave it as a primary App ID

### 4. Services ID (this is the "client ID")

**Identifiers**, **+**, **Services IDs**:

- Description: `Sticks N Boulders web` (Apple shows this on the consent sheet)
- Identifier: `uk.co.sticksnboulders.web` (must differ from the App ID)

Then open it, tick **Sign in with Apple**, **Configure**:

- Primary App ID: the one from step 3
- **Domains and Subdomains:** `appwrite.jp-homelab.work`
- **Return URLs:**
  `https://appwrite.jp-homelab.work/v1/account/sessions/oauth2/callback/apple/6a9863c5001f32855e65`

[Fact] Appwrite builds that callback as
`<api host>/v1/account/sessions/oauth2/callback/<provider>/<projectId>`
(`app/controllers/api/account.php` line 1272 at tag 1.9.6), the endpoint is
`https://appwrite.jp-homelab.work/v1`, and the project id is
`6a9863c5001f32855e65` (`appwrite.config.json`). Copy the URL Appwrite's
console shows in its Apple dialog and check it matches exactly; if they differ,
the console wins.

The return URL is Appwrite's, not the app's. Apple posts back to Appwrite, and
Appwrite then sends the browser to `https://www.sticksnboulders.co.uk/sign-in/callback`.
`www.sticksnboulders.co.uk` does not need to be registered with Apple.

[Fact] No file needs uploading to the domain (same Apple page).

When the instance moves to Appwrite Cloud in January 2027 the callback host and
possibly the project id change, so this return URL must be edited then.

### 5. Sign in with Apple key

**Keys**, **+**:

- Key name: `SnB Sign in with Apple`
- Tick **Sign in with Apple**, **Configure**, choose the primary App ID from
  step 3, save
- **Continue**, **Register**, **Download**

[Fact] Apple lets you download the `.p8` file once only
([Create a private key](https://developer.apple.com/help/account/keys/create-a-private-key/)).
Keep it in the password manager. Note the **Key ID** shown on the key's page.

### 6. Appwrite console

Auth, **Settings**, **Apple**, enable, and fill in:

| Appwrite field | Value |
| --- | --- |
| Services ID | the identifier from step 4, e.g. `uk.co.sticksnboulders.web` |
| Key ID | from step 5 |
| Team ID | from step 2 |
| P8 File | the full text of the `.p8` file, including the BEGIN and END lines |

[Fact] Appwrite reads these as the provider's app id (sent to Apple as
`client_id` and used as the JWT `sub`) and a JSON secret with keys `keyID`,
`teamID` and `p8`, from which it signs the ES256 client secret
(`Apple.php` `getLoginURL` and `getAppSecret`). [Unverified] the exact field
labels in the 1.9.6 console; match by meaning if they differ.

No new web platform is needed: the app's hosts are already registered.

### 7. Turn the button on

Set `NEXT_PUBLIC_APPLE_SIGNIN=on` in Vercel (Production and Preview) and
redeploy. It is inlined at build time, so a redeploy is required. Exactly `on`
shows the button; any other value hides it.

## Hide My Email and names

[Fact] Apple lets the person hide their address, and Appwrite then receives a
`@privaterelay.appleid.com` address from the ID token (`Apple.php`
`getUserEmail` reads the `email` claim). [Fact] Appwrite takes the name from
the `user` form field Apple posts (`account.php` at 1.9.6, OAuth redirect handler),
and [Unverified, widely reported] Apple sends that field only on the very first
authorisation.

What the app does with that:

- The relay address is a real, verified address and works as the account's
  email. Nothing in sign-in depends on recognising it.
- `fallbackName` (`lib/profile/profile.ts`) never uses a relay address's random
  local part as a display name; it falls back to "Athlete", and the first-run
  form asks for a real name, which is what the coach sees.
- An email-and-password attempt on that relay address gets the "You signed up
  with Apple" hint from `/api/auth/method-hint`, as Google does.
- Mail to a relay address bounces unless the sender is registered with Apple.
  [Fact] "If you don't register all the source domains or emails that you use,
  email sent to the private relay service will result in a bounce message", and
  registered domains need SPF, with DKIM where the provider's domain is the
  envelope sender ([Private email relay](https://developer.apple.com/help/account/capabilities/configure-private-email-relay-service/)).
  Appwrite sends through Resend (`docs/appwrite-smtp.md`), so register the
  `_APP_SYSTEM_EMAIL_ADDRESS` domain under Certificates, Identifiers & Profiles,
  **Services**, **Sign in with Apple for Email Communication**, before relying
  on password-reset or other mail to Apple users.
- If the person later turns off forwarding for the app in their Apple ID
  settings, mail to the relay stops arriving. Sign-in keeps working.

## Test checklist

Run after step 7, on the production build, signed out each time.

1. Desktop Safari: Continue with Apple, approve, land on `/welcome` (new
   account) or the side last used. Reload: still signed in.
2. Same, choosing **Hide My Email**. The first-run name field is empty or
   "Athlete", never a random string. Appwrite console, Auth, Users: the email
   ends `@privaterelay.appleid.com`.
3. Same, choosing **Share My Email**: the account's email is the real address.
4. Cancel on Apple's sheet: back on `/sign-in` with "Apple was cancelled before
   it finished", not a silent page.
5. iPhone Safari tab: steps 1 and 4.
6. Sign out, sign back in with Apple: lands on the side last used. Name is
   unchanged (Apple sends no name the second time).
7. iPhone home-screen app, opened from the icon: Continue with Apple. Pass: the
   app itself ends up signed in. Fail: Safari ends up signed in and the app
   does not. Record which.
8. Sign in with Apple using an Apple ID whose shared email already has an
   email and password account here: expect to land in that existing account,
   not a new one. [Fact] Appwrite 1.9.6 attaches the Apple identity to the user
   with that email when Apple marks the email verified, and refuses with a
   generic bad request otherwise (`account.php`, the "same email" lookup in
   the OAuth redirect handler). A refusal shows "Signing in with Apple didn't
   work" here. With Hide My Email the relay address matches nobody, so a new
   account is made; that is expected.
9. Turn the flag off and redeploy: the button disappears and Google and email
   still work.

If a step fails with an Appwrite error page instead of a return to the app,
check `docker compose logs appwrite --since 10m | grep -i apple` on the Appwrite
host. If Apple's POST back never reaches Appwrite, check the Cloudflare
dashboard's Security Events for a challenge on
`/v1/account/sessions/oauth2/callback/apple/*`; Apple's form post is a
cross-site POST, which a bot rule can block.
