// ============================================================
// Public pages required by Google Play
// ============================================================
//   GET /privacy-policy   privacy policy URL for the store listing
//   GET /delete-account   account deletion URL for the Data safety form
//   GET /support          support page
//
// Contact details come from the environment so nothing is invented here:
//   SUPPORT_PHONE, SUPPORT_EMAIL, COMPANY_ADDRESS
// Keep the wording in step with the in-app policy (Frontend/lib/locales).
// ============================================================

import { Router, Response } from 'express';

const COMPANY = 'VSYK Chits Private Limited';
const UPDATED = '19 December 2026';

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function contactBlock(): string {
  const phone = (process.env.SUPPORT_PHONE || '').trim();
  const email = (process.env.SUPPORT_EMAIL || '').trim();
  const address = (process.env.COMPANY_ADDRESS || '').trim();
  const rows = [
    phone && `<li>Phone: <a href="tel:${escapeHtml(phone.replace(/[^\d+]/g, ''))}">${escapeHtml(phone)}</a></li>`,
    email && `<li>Email: <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></li>`,
    address && `<li>Address: ${escapeHtml(address)}</li>`,
  ].filter(Boolean);
  if (!rows.length) console.warn('[Legal] SUPPORT_PHONE / SUPPORT_EMAIL are not set; public pages show no contact details.');
  return rows.length
    ? `<p>${COMPANY}</p><ul>${rows.join('')}</ul>`
    : `<p>${COMPANY}. Please contact your VSYK agent or branch office.</p>`;
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} | VSYK Chits</title>
<style>
body{margin:0;background:#f8fafc;color:#0b1c30;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 20px 64px}
h1{color:#005e7d;font-size:28px;line-height:1.25;margin:0 0 4px}h2{font-size:19px;margin:32px 0 8px}
.meta{color:#475569;margin:0 0 24px}a{color:#005e7d}li{margin:4px 0}nav{margin-top:40px;border-top:1px solid #e2e8f0;padding-top:16px}nav a{margin-right:16px}
</style></head><body><main><h1>${title}</h1>${body}
<nav><a href="/privacy-policy">Privacy policy</a><a href="/delete-account">Delete account</a><a href="/support">Support</a></nav>
</main></body></html>`;
}

const send = (res: Response, title: string, body: string) =>
  res.set('Cache-Control', 'public, max-age=300').type('html').send(page(title, body));

export const legalRouter = Router();

legalRouter.get('/privacy-policy', (_req, res) => send(res, 'Privacy policy', `
<p class="meta">VSYK Chits app, published by ${COMPANY}. Last updated ${UPDATED}.</p>
<h2>Information we collect</h2><ul>
<li><b>Identity and contact:</b> name, mobile number, email, age, gender and address.</li>
<li><b>KYC details:</b> PAN, Aadhaar number and GSTIN, recorded by authorised VSYK staff.</li>
<li><b>Chit records:</b> group membership, instalments, payments, dividends, prize payouts, auction bids and exit requests.</li>
<li><b>Device:</b> a notification token, so we can send the alerts you allow.</li></ul>
<p>The app does not collect your location, contacts, photos, SMS or call history.</p>
<h2>How we use it</h2>
<p>To verify who you are, run your chit groups and auctions, record and receipt payments, send login codes and service alerts, prevent fraud, support your account and meet our legal duties. We do not sell your information or use it for advertising.</p>
<h2>Who processes it for us</h2><ul>
<li>Supabase: database and sign-in.</li><li>Railway: application hosting.</li>
<li>Gupshup and WhatsApp: delivery of login codes and service messages.</li>
<li>Google Firebase Cloud Messaging: delivery of app notifications.</li>
<li>Our payment provider, when online payment is offered. Card, UPI and bank details are entered with the provider and are not stored by VSYK.</li></ul>
<p>We also share information when the law, a court or a regulator requires it.</p>
<h2>WhatsApp messages</h2><p>We send a login code when you ask for one. You can stop other service messages at any time by replying STOP.</p>
<h2>Security and retention</h2><p>Information is encrypted in transit and access is limited to authorised staff. We keep your information while you are a customer. After that we keep financial and KYC records only for as long as the law requires.</p>
<h2>Your choices</h2><p>You can view and correct your profile in the app, and ask us to delete your account. See <a href="/delete-account">Delete account</a>.</p>
<h2>Children</h2><p>The service is only for people aged 18 and over.</p>
<h2>Contact</h2>${contactBlock()}`));

legalRouter.get('/delete-account', (_req, res) => send(res, 'Delete your account', `
<p class="meta">For the VSYK Chits app, published by ${COMPANY}.</p>
<h2>Ask in the app</h2><ol><li>Open the VSYK Chits app and sign in.</li><li>Go to <b>Profile</b>.</li><li>Tap <b>Request account deletion</b> and confirm.</li></ol>
<h2>Ask without the app</h2><p>Contact us from your registered mobile number or email and ask for your VSYK Chits account to be deleted. We will confirm it is you first.</p>${contactBlock()}
<h2>What happens next</h2><p>Our staff review the request, because an active chit can have money still owed by you or to you. We will contact you if anything must be settled first.</p>
<h2>What is deleted</h2><p>Your sign-in, name, mobile number, email, age, gender, address, PAN, Aadhaar, GSTIN, notes and notification tokens.</p>
<h2>What is kept</h2><p>Chit, auction and payment records are kept without your personal details for as long as the law requires, because other members' accounts depend on them.</p>`));

legalRouter.get('/support', (_req, res) => send(res, 'Support', `
<p class="meta">Help with the VSYK Chits app.</p>${contactBlock()}
<h2>Login code not arriving?</h2><p>The code is sent on WhatsApp to the mobile number registered with VSYK, and only if you are in an active chit group. Check that number has WhatsApp, wait one minute, then tap Resend. If it still does not arrive, contact us.</p>
<h2>Payment taken but not shown?</h2><p>Do not pay again. Open the chit in the app and tap Pay: the app checks your last payment first. If it still does not show, contact us with the payment reference.</p>`));
