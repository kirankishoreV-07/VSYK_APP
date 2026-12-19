// ============================================================
// Member auth — resolve the caller's customer row from their JWT
// ============================================================
// Identity comes from customers.auth_user_id, the same link RLS uses
// (current_customer_id() in 037). Never read customer_id from the JWT's
// user_metadata: a signed-in user can edit that themselves through
// supabase.auth.updateUser(), which would let them act as another customer.
// ============================================================

import { Request } from 'express';
import { SupabaseClient } from '@supabase/supabase-js';

export async function getAuthedCustomerId(admin: SupabaseClient, req: Request): Promise<string | null> {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return null;

  const { data: customer, error: customerError } = await admin
    .from('customers')
    .select('id, deletion_processed_at')
    .eq('auth_user_id', data.user.id)
    .maybeSingle();
  if (customerError) {
    console.error('[Member auth] Customer lookup failed:', customerError.message);
    return null;
  }
  if (!customer || (customer as any).deletion_processed_at) return null;
  return (customer as any).id as string;
}
