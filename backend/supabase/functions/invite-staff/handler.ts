// Request handling for staff invitations. Dependencies are passed in so the
// access rules can be tested without a deployed function.
type Reply = { data: unknown; error: { message: string; code?: string } | null };
type Client = {
  rpc: (name: string, args?: Record<string, unknown>) => PromiseLike<Reply>;
  auth: { admin: { inviteUserByEmail: (email: string, options: { redirectTo: string }) =>
    Promise<{ data: { user: { id: string } | null }; error: { message: string } | null }> } };
};
type Dependencies = {
  env: (name: string) => string | undefined;
  createClient: (url: string, key: string, options: Record<string, unknown>) => Client;
};

/** The current key dictionary, or the legacy key on projects that still use it. */
function apiKey(env: Dependencies['env'], dictionary: string, legacy: string) {
  try {
    const key = JSON.parse(env(dictionary) ?? '{}').default;
    if (typeof key === 'string' && key) return key;
  } catch { /* use the legacy key */ }
  return env(legacy);
}

export function createHandler({ env, createClient }: Dependencies) {
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin') ?? '';
    const allowed = (env('CUSTODY_APP_ORIGIN') ?? '').split(',').map(value => value.trim()).filter(Boolean).includes(origin);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Vary': 'Origin',
    };
    if (allowed) Object.assign(headers, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
    });
    const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers });
    if (!allowed) return reply(403, { error: 'Application origin is unavailable' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return reply(405, { error: 'Expected POST' });

    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return reply(401, { error: 'Sign in first' });
    const url = env('SUPABASE_URL');
    const publicKey = apiKey(env, 'SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
    const secretKey = apiKey(env, 'SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !publicKey || !secretKey) return reply(503, { error: 'Staff invitation service is unavailable' });

    // The database verifies the caller's token and decides whether they are an
    // Admin. The secret key is not used until that check has passed.
    const auth = { persistSession: false, autoRefreshToken: false };
    const caller = createClient(url, publicKey, { auth, global: { headers: { Authorization: authorization } } });
    const role = await caller.rpc('my_role');
    if (role.error || role.data !== 'admin') return reply(403, { error: 'Admin access required' });

    const text = await request.text();
    if (text.length > 1024) return reply(413, { error: 'Request is too large' });
    let input: unknown;
    try { input = JSON.parse(text); } catch { input = null; }
    const value = (input as { email?: unknown } | null)?.email;
    const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: 'Enter a valid email address' });

    const invitation = await caller.rpc('begin_staff_invite', { p_email: email });
    if (invitation.error) {
      // P0001 marks a message written for staff. Keep anything else internal.
      return reply(400, { error: invitation.error.code === 'P0001' ? invitation.error.message : 'The invitation could not be started' });
    }
    if (invitation.data) return reply(200, { id: invitation.data });
    const { data, error } = await createClient(url, secretKey, { auth }).auth.admin
      .inviteUserByEmail(email, { redirectTo: origin + '/?password=1' });
    if (error || !data.user) {
      console.error('Invitation failed:', error?.message);
      return reply(502, { error: 'Invitation failed. Check the Auth email configuration and try again.' });
    }
    return reply(200, { id: data.user.id });
  };
}
