# VSYK Chits: Play Store readiness, 19 December 2026

**Not ready to submit yet.** The app and backend code are in good shape, but the live backend is offline, nothing has run on a real Android phone, and several items need the owner.

How it was tested: the real backend and the real app (web build) ran against a full local copy of Supabase in Docker, with made-up customers, a fake Razorpay and WhatsApp sending switched off. Live data was never written to. Nothing was committed, pushed, deployed or submitted.

"Working" below means it was exercised in that setup. Native-only behaviour is listed separately.

## 1. Feature results

### Customer side

| Feature | Result | Notes |
|---|---|---|
| Splash, saved login | Fixed | Was stuck or signed people out when offline. Now says so and recovers by itself |
| Onboarding (3 pages) | Fixed | Pages 2 and 3 never appeared |
| WhatsApp code login | Fixed | Mobile numbers starting with 91 could not log in at all |
| Login screen extras | Fixed | Removed a biometric switch that did nothing and the "Quantum Vault" claim. Support and privacy links now work |
| Home | Fixed | Removed the invented 850/650/400 "health score"; shows KYC status instead. Reminders now show as set |
| My chits, search, filters | Fixed | "Completed" was always empty; cash groups always showed month 1 as due |
| Chit detail and timeline | Fixed | Back stopped working on the second visit. Part-payments showed as ₹0 paid |
| Pay instalment | Off in release 1 | Customers see "pay through VSYK staff". The online flow was fixed and passed with a fake gateway, ready for later |
| Live auction: join, bid, outbid, retract, closed | Working | Includes live updates from another bidder |
| Payment history and CSV export | Working | Error and retry screen added |
| Join a group | Working | |
| Profile edit, language, sign out | Fixed | State could not be changed once set. Sign-out now clears cached data and stops alerts to that phone |
| Account deletion request | Fixed | Staff had no way to see requests; there is now a screen for them |
| Privacy policy | Working | Public web page added too |
| Nominees | Fixed, not linked | Crashed on real data (wrong column). No menu leads to it, and there is no way to add a nominee |
| Exit / foreclosure request | Working, not linked | No menu leads to it and no admin screen shows requests |
| Financial insights | Removed | Every figure was invented ("+12.4% APR") |

### Admin side

| Feature | Result | Notes |
|---|---|---|
| Login, access control, logout | Working | Members cannot reach admin screens or admin APIs |
| Dashboard and reports | Fixed | Totals would have been wrong after 1,000 payments. A failed load showed ₹0 |
| Customers: list, search, validation, detail pages | Fixed | "Pending now" counted future months. Developer "TODO" text removed. Call and Email changed for Android 11+, not tested on a phone |
| Create customer, enrol member, delete customer | Working | Tested on screen |
| Record payment | Working | Over-payment refused |
| Half-share members | Fixed | Screens showed, and cash groups collected, the full instalment instead of half |
| Live auction, declare winner, settlement | Working | Dues, dividend and prize checked for every member |
| Prize payout | Working | Part payout saved; paying more than the prize is refused |
| Collections follow-ups | Working | Add staff, assign staff, mark contacted |
| Create group | Fixed | A new group had no auctions to set up until the page was refreshed by hand |
| Delete group; add, edit and delete a cash entry | Working | Includes wrong-name and over-collection checks |
| Schedule auction | Working | Wrong limits refused. Picking the date itself needs a phone |
| Edit group | Does not exist | The app has no screen to change a group after it is created |

### Not testable on this computer (no Android SDK, emulator or phone)

Razorpay's own payment screen, push notifications, the phone's Back button, keyboard and camera-cutout spacing, sharing the CSV file, the signed app bundle, and 16 KB memory-page support.

## 2. Money and security fixes

- **Paying twice.** If the phone lost signal after paying, the app said "failed" and let the customer pay again. The server now checks the last attempt first, reuses the same order, and has a Razorpay webhook to record payments even if the app is closed.
- **Acting as another customer.** A logged-in member could change the ID the backend trusted and, for example, request deletion of someone else's account.
- **Direct database access.** A member could insert an instalment marked paid, enrol without checks, or change a bid after placing it. Closed by the database update, applied to the live database on 19 December 2026.
- **Migration 043** could not be applied to a new database. Fixed. The live database already has its functions.

## 3. Google Play checklist

| Item | Status |
|---|---|
| Target Android 16 (API 36), required since 31 Aug 2026 | Set by Expo SDK 54. Confirm on the built bundle |
| App bundle build | Configured in `eas.json`. Not built |
| 16 KB memory pages | Not checked. Needs the built bundle (Razorpay's library is the one to watch) |
| App icon, splash, adaptive icon | Fixed. Were Expo placeholders; now made from `assets/logo.png` |
| Permissions | Internet, vibration and notifications. Storage and "draw over other apps" blocked. Cloud backup of login data turned off |
| Privacy policy in the app and on the web | Pages written at `/privacy-policy`, `/delete-account`, `/support`. Need deployment, your contact details and your approval |
| Account deletion, in app and on the web | Done in code |
| Reviewer login | Code ready: one demo number with a fixed code (`REVIEW_LOGIN_PHONE`, `REVIEW_LOGIN_CODE`). Off by default |
| Backend online | Done on 19 December 2026: `https://p01--vsykbackend--mrhmnzsy2ytf.code.run` (Northflank) |
| Organization developer account | **You.** Google requires it for financial services. Needs a D-U-N-S number |
| 12 testers for 14 days | Only for personal accounts made after 13 Nov 2023 |
| Financial features form | **You.** Tick "Crowdfunding and chit funds" |
| Data safety form | **You.** Declare name, phone, email, address, government ID, payment history, other financial info, device token |
| Content rating, audience (18+), ads (none) | **You** |
| Store images | Icon can be made from the logo. Feature graphic 1024 x 500 and at least 2 phone screenshots still needed |
| Chit fund permissions | **You.** Chit Funds Act 1982 registration and prior sanction for each group; ask your adviser |

Sources: [target API](https://support.google.com/googleplay/android-developer/answer/11926878), [account type](https://support.google.com/googleplay/android-developer/answer/13634885), [testing](https://support.google.com/googleplay/android-developer/answer/14151465), [deletion](https://support.google.com/googleplay/android-developer/answer/13327111), [data safety](https://support.google.com/googleplay/android-developer/answer/10787469), [reviewer access](https://support.google.com/googleplay/android-developer/answer/15748846), [financial features](https://support.google.com/googleplay/android-developer/answer/13849271), [16 KB pages](https://developer.android.com/guide/practices/page-sizes), [store images](https://support.google.com/googleplay/android-developer/answer/9866151).

## 4. WhatsApp (Gupshup)

- The key works, and all six configured templates are approved with the right number of fields.
- The chatbot passed every check in dry-run mode. No message was sent and no credits were used.
- Incoming messages cannot work until the backend is back online and the Gupshup webhook points to it.
- `vsyk_customer_welcome_v2` is approved but `GUPSHUP_TEMPLATE_CUSTOMER_WELCOME` is blank, so welcome messages are not sent. There is no template yet for personal auction reminders.
- The bot told customers to "reply here" for support, but nobody reads those replies. It now gives your support contact.
- WhatsApp's policy prohibits debt collection. Ask Gupshup in writing whether due and overdue reminders are allowed for you.

## 5. Payment gateway

**Recommendation: apply to Cashfree, with bank transfer to a virtual account as the main option and UPI second.** Razorpay stays until you approve a change.

| Provider | Chit funds accepted? | Published fee, before 18% GST |
|---|---|---|
| Razorpay (now) | **No.** Terms bar chit funds except government ones | 2% |
| Cashfree | **With approval.** "Restricted", needs their risk team | About 1.95%; **₹20 flat** for transfers to a virtual account |
| PayU | Possibly. On their "cautious" list, not the banned one | 2%; UPI price on request |
| Easebuzz | No, unless licensed by the RBI | Not published |
| Zoho Payments | No | From 0.5% for UPI |
| PhonePe, Paytm | Not confirmed | 1.99% |

On one ₹95,000 instalment, including GST: about **₹2,242** with Razorpay at 2%, or **₹24** by transfer to a Cashfree virtual account.

UPI rule from the government (September 2026): free up to ₹2,000, then 0.4% capped at ₹300. Gateways add their own fee on top. The start date was reported as 15 October 2026 and then as postponed, so confirm it with the provider.

How it would connect (details to confirm with Cashfree): each member gets their own virtual account number and UPI ID. They pay from any bank app, Cashfree notifies the backend, and the existing ledger records it. The same database functions and app screens are reused; the Razorpay-specific part of `Backend/src/payments/payments.ts` would be replaced.

**Decision (19 December 2026): release 1 has no online payment; Cashfree comes in a later update.** `EXPO_PUBLIC_ONLINE_PAYMENTS` is `false` in every build profile in `eas.json`. Set `ONLINE_PAYMENTS_ENABLED=false` on the backend too. The approved WhatsApp reminder templates still say "complete the payment in the VSYK Chits app", so keep reminders off until that wording is changed or online payment is live.

Sources: [Razorpay terms](https://razorpay.com/terms/), [Razorpay pricing](https://razorpay.com/pricing/), [Cashfree terms](https://www.cashfree.com/tnc/), [Cashfree pricing](https://www.cashfree.com/payment-gateway-charges/), [PayU categories](https://payu.in/bannedrestrictedcategorylist/), [PayU pricing](https://payu.in/pricing/), [Easebuzz terms](https://easebuzz.in/terms/), [Zoho restrictions](https://www.zoho.com/in/payments/prohibited-restricted-businesses.html), [Paytm pricing](https://www.paytmpayments.com/pricing), [PhonePe pricing](https://business.phonepe.com/payment-gateway/pricing), [UPI charges, PIB](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2310586&reg=48&lang=1).

## 6. Where to run the backend

Prices read from the official pages on 19 December 2026.

| Option | Cost | Always on? |
|---|---|---|
| **Railway Hobby (recommended)** | $5 a month including $5 of usage; heavy use costs more | Yes |
| **Northflank Sandbox (free choice)** | Free, but needs a payment card on file | Yes, "no sleeping" |
| Fly.io, 512 MB | About $3.69 a month | Yes |
| Render Starter | $7 a month | Yes |
| Render Free, Railway Free | Free | No. They sleep, and waking can take about a minute, so login would time out |

`Backend/Dockerfile` lets the same backend run on any of these. Supabase's free plan also pauses a project after one week without use; the Pro plan ($25 a month) does not.

Sources: [Railway](https://railway.com/pricing), [Northflank](https://northflank.com/pricing), [Fly.io](https://docs.fly.io/about/pricing), [Render](https://render.com/pricing), [Render free limits](https://render.com/docs/free), [Supabase](https://supabase.com/pricing).

## 7. Before release, in this order

1. Done: the database update is applied. Never run migration 042 again after it.
2. Done: the backend runs on Northflank and `eas.json` points to it.
3. Set on the backend: `SUPPORT_PHONE`, `SUPPORT_EMAIL`, `COMPANY_ADDRESS`, `ONLINE_PAYMENTS_ENABLED=false`, and Firebase credentials for push. Set `EXPO_PUBLIC_SUPPORT_PHONE` for the app.
4. Decide on `ENABLE_SCHEDULER`. While it is off, auctions do not open or close by themselves and no reminders go out. **Turning it on sends real WhatsApp messages to everyone with a due or overdue instalment.**
5. Confirm the passwords and keys listed as exposed in `RELEASE_HANDOVER.md` were changed.
6. Build the app bundle and test it on at least one real Android phone.

## 8. Open points

- A draft group already shows month 1 as payable.
- Customers with no active group cannot log in, so they cannot see old records.
- Staff notes on a customer are visible to, and editable by, that customer.
- On very narrow phones (320 px) a few long Tamil words still break across lines. New Tamil wording needs a native reader's check.
