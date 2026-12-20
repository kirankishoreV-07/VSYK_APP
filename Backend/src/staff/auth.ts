// ============================================================
// Staff login and identity
// ============================================================
// Staff sign in with their mobile number and a password the admin sets. The
// resulting session has no direct table access (migration 047); every staff
// request is re-checked here, so removing a staff member takes effect at once.
// ============================================================

import { Router, Request, Response } from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { isValidIndianMobile, normalizePhoneToDb } from '../whatsapp/phoneUtils';

let service: SupabaseClient | null = null;
export function getServiceClient(): SupabaseClient | null {
  if (service) return service;
  const url = process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) return null;
  service = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return service;
}

export const staffAuthRouter = Router();

staffAuthRouter.post('/login', async (req: Request, res: Response) => {
  const refuse = () => res.status(401).json({ error: 'The mobile number or password is incorrect.' });
  try {
    const phone = normalizePhoneToDb(String(req.body?.phone || ''));
    const password = String(req.body?.password || '');
    if (!password || !isValidIndianMobile(phone)) return refuse();

    const sb = getServiceClient();
    const anonKey = process.env.SUPABASE_ANON_KEY || '';
    if (!sb || !anonKey) return res.status(503).json({ error: 'Staff login is not available right now.' });

    const { data: staff, error } = await sb
      .from('staff_members')
      .select('id, auth_user_id')
      .eq('phone', phone)
      .eq('active', true)
      .not('auth_user_id', 'is', null)
      .maybeSingle();
    if (error) {
      console.error('[Staff auth] lookup failed:', error.message);
      return res.status(503).json({ error: 'Staff login is not available right now.' });
    }
    if (!staff) return refuse();

    const { data: user } = await sb.auth.admin.getUserById((staff as any).auth_user_id);
    if (!user.user?.email) return refuse();

    const verifier = createClient(process.env.SUPABASE_URL || '', anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signIn, error: signInError } = await verifier.auth.signInWithPassword({ email: user.user.email, password });
    if (signInError || !signIn.session) {
      if (signInError && (!signInError.status || signInError.status >= 500)) {
        return res.status(503).json({ error: 'Staff login is not available right now.' });
      }
      return refuse();
    }
    return res.json({
      ok: true,
      session: { access_token: signIn.session.access_token, refresh_token: signIn.session.refresh_token },
    });
  } catch (error: any) {
    console.error('[Staff auth] login failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not complete staff login.' });
  }
});

export async function requireStaffAuth(req: Request, res: Response, next: () => void) {
  const sb = getServiceClient();
  if (!sb) return res.status(503).json({ error: 'Service unavailable.' });
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Unauthorized.' });

  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) {
    const outage = error && (!error.status || error.status >= 500);
    return res.status(outage ? 503 : 401).json({ error: outage ? 'Service unavailable.' : 'Unauthorized.' });
  }
  const { data: staff, error: staffError } = await sb
    .from('staff_members')
    .select('id, full_name')
    .eq('auth_user_id', data.user.id)
    .eq('active', true)
    .maybeSingle();
  if (staffError) return res.status(503).json({ error: 'Service unavailable.' });
  if (!staff) return res.status(401).json({ error: 'Unauthorized.' });
  res.locals.staff = staff;
  next();
}
