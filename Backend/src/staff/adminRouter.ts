// ============================================================
// Admin side of staff logins: give, reset and remove a login, and confirm
// or reject the collections staff report.
// ============================================================

import { Router, Request, Response } from 'express';
import { requireAdminAuth } from '../middleware/adminAuth';
import { getServiceClient } from './auth';

export const adminStaffRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Create or reset a staff login. A reset replaces the account, which signs
 * the staff member out on every phone.
 */
adminStaffRouter.post('/staff/:id/login', requireAdminAuth, async (req: Request, res: Response) => {
  const sb = getServiceClient();
  if (!sb) return res.status(503).json({ error: 'Service unavailable.' });
  let createdUser: string | null = null;
  try {
    const id = String(req.params.id);
    const password = String(req.body?.password || '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'Invalid staff member.' });
    if (password.length < 8 || password.length > 72) return res.status(400).json({ error: 'Use a password of at least 8 characters.' });

    const { data: staff, error } = await sb.from('staff_members').select('id, full_name, auth_user_id').eq('id', id).eq('active', true).maybeSingle();
    if (error) throw error;
    if (!staff) return res.status(404).json({ error: 'This staff member was not found.' });
    const previousUser = (staff as any).auth_user_id as string | null;

    const { data: created, error: createError } = await sb.auth.admin.createUser({
      email: `staff+${id.replace(/-/g, '')}.${Date.now()}@auth.vsyk.local`,
      password,
      email_confirm: true,
      user_metadata: { role: 'staff' },
    });
    if (createError || !created.user) {
      if (createError?.status && createError.status < 500) return res.status(400).json({ error: createError.message });
      throw createError || new Error('No user returned');
    }
    createdUser = created.user.id;

    const { error: linkError } = await sb.from('staff_members').update({ auth_user_id: createdUser }).eq('id', id);
    if (linkError) {
      await sb.auth.admin.deleteUser(createdUser).catch(() => undefined);
      if (linkError.code === '23505') return res.status(409).json({ error: 'Another staff login already uses this mobile number.' });
      throw linkError;
    }
    if (previousUser) {
      const { error: oldError } = await sb.auth.admin.deleteUser(previousUser);
      if (oldError) console.error('[Staff admin] old login was unlinked but not deleted:', oldError.message);
    }
    return res.json({ ok: true });
  } catch (error: any) {
    console.error('[Staff admin] login setup failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not save the staff login. Please try again.' });
  }
});

/** Remove a staff member: their login stops working immediately. */
adminStaffRouter.post('/staff/:id/remove', requireAdminAuth, async (req: Request, res: Response) => {
  const sb = getServiceClient();
  if (!sb) return res.status(503).json({ error: 'Service unavailable.' });
  try {
    const id = String(req.params.id);
    if (!UUID.test(id)) return res.status(400).json({ error: 'Invalid staff member.' });
    const { data: staff, error } = await sb.from('staff_members').update({ active: false }).eq('id', id).select('auth_user_id').maybeSingle();
    if (error) throw error;
    if (!staff) return res.status(404).json({ error: 'This staff member was not found.' });
    if ((staff as any).auth_user_id) {
      const { error: deleteError } = await sb.auth.admin.deleteUser((staff as any).auth_user_id);
      if (deleteError) console.error('[Staff admin] login not deleted (staff is inactive):', deleteError.message);
    }
    return res.json({ ok: true });
  } catch (error: any) {
    console.error('[Staff admin] remove failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not remove this staff member. Please try again.' });
  }
});

adminStaffRouter.post('/staff-collections/:id/review', requireAdminAuth, async (req: Request, res: Response) => {
  const sb = getServiceClient();
  if (!sb) return res.status(503).json({ error: 'Service unavailable.' });
  try {
    const id = String(req.params.id);
    const confirm = req.body?.confirm;
    const reason = String(req.body?.reason || '').trim().slice(0, 300) || null;
    if (!UUID.test(id) || typeof confirm !== 'boolean') return res.status(400).json({ error: 'Invalid review.' });
    if (!confirm && !reason) return res.status(400).json({ error: 'Enter a reason so the staff member knows what to fix.' });

    const { error } = await sb.rpc('review_staff_collection', {
      p_collection_id: id, p_admin_id: res.locals.adminUserId, p_confirm: confirm, p_reason: confirm ? null : reason,
    });
    if (error) {
      if (/ALREADY_REVIEWED/.test(error.message)) return res.status(409).json({ error: 'This entry was already reviewed or cancelled.' });
      if (/NOT_FOUND/.test(error.message)) return res.status(404).json({ error: 'This entry was not found.' });
      if (/NOT_DUE/.test(error.message)) return res.status(409).json({ error: 'This instalment is not finalized, so a payment cannot be recorded.' });
      if (/exceeds/.test(error.message)) return res.status(409).json({ error: 'This is more than the balance left. The payment may already be recorded, so check the customer’s history and reject this entry if so.' });
      throw error;
    }
    return res.json({ ok: true });
  } catch (error: any) {
    console.error('[Staff admin] review failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not save the review. Please try again.' });
  }
});
