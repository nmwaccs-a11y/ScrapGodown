import { createClient } from 'npm:@supabase/supabase-js@2.108.2';

Deno.serve(async request => {
  const origin = request.headers.get('origin');
  const appOrigin = Deno.env.get('CUSTODY_APP_ORIGIN');
  const allowed = Boolean(appOrigin && appOrigin === origin);
  const headers = {
    'Content-Type': 'application/json',
    'Vary': 'Origin',
    'Access-Control-Allow-Origin': allowed ? origin! : 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
  };
  const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers });
  if (!allowed || !appOrigin) return reply(403, { error: 'Application origin is unavailable' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Expected POST' });

  const auth = request.headers.get('authorization');
  const url = Deno.env.get('SUPABASE_URL');
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!auth?.startsWith('Bearer ')) return reply(401, { error: 'Sign in first' });
  if (!url || !publicKey || !serviceKey) return reply(503, { error: 'Staff invitation service is unavailable' });
  const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
  const staff = createClient(url, publicKey, { ...clientOptions, global: { headers: { Authorization: auth } } });
  const { data: role } = await staff.rpc('my_role');
  if (role !== 'admin') return reply(403, { error: 'Admin access required' });

  const input = await request.json().catch(() => null);
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: 'Enter a valid email address' });

  const find = () => staff.rpc('find_staff_auth_user', { p_email: email });
  const { data: existing, error: lookupError } = await find();
  if (lookupError) return reply(403, { error: 'Auth user lookup is unavailable' });
  if (existing) return reply(200, { id: existing });
  const admin = createClient(url, serviceKey, clientOptions);
  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: appOrigin + '/?password=1' });
  if (error || !data.user) {
    const { data: raced } = await find();
    if (raced) return reply(200, { id: raced });
    return reply(502, { error: 'Invitation failed. Check the Auth email configuration and try again.' });
  }
  return reply(200, { id: data.user.id });
});
