# Staff login

Collection staff have their own login (Login screen → **Staff**, mobile number + password set by the admin).

**Setup order:** run `Frontend/supabase/migrations/047_staff_login.sql` in the Supabase SQL Editor first, then deploy the backend, then install a new app build.

**Admin:** Settings → Collections Follow-ups → **Staff** to add staff, give a login, set a new password or remove someone. Assign customers on the follow-up cards; assignments carry over to the next day. Reported money appears under Settings → **Staff Collections to Confirm**.

**Staff see:** their assigned customers (name, phone, address, instalment and ticket number, amount left, due date), and their own entries. They do not see group names, chit values, dividends, auctions, reports or other staff's work.

**Money:** a staff entry is only a report. The instalment is marked paid when an admin presses Confirm, through `record_admin_installment_payment`, the same function used when the admin records a payment.

**How access is enforced**
- `/api/staff/*` (`Backend/src/staff/router.ts`) re-checks the staff member on every request and lists returned fields one by one.
- Migration 047 blocks staff sessions from every RLS-protected table. **A table created later needs the same `no_direct_staff_access` policy:** re-run 047, which is safe to repeat.
- A new password replaces the account, so old phones are signed out. Removing staff stops access at once.

**Registered chits only.** Unregistered (`unaccounted`) chits are not available in the staff app.
