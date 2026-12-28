import { createClient } from '@supabase/supabase-js';
import type { Backend, Query } from './model';

export const configured = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
export const demo = !configured && (import.meta.env.DEV || import.meta.env.VITE_DEMO === 'true');

export class SaveError extends Error {
  constructor(message: string, public uncertain = false) { super(message); }
}

export async function connect(): Promise<Backend> {
  if (demo) return (await import('./demo')).connectDemo();
  if (!configured) throw new Error('Set the dedicated Supabase URL and publishable key, then rebuild the app.');

  const client = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
  const bucket = client.storage.from('custody-evidence');
  return {
    async user() {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      return data.session?.user.id ?? null;
    },
    async login(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      return data.user.id;
    },
    async logout() {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw error;
    },
    async list<T>(table: string, options: Query = {}) {
      const records: T[] = [];
      const size = options.limit ?? 500;
      for (let start = options.offset ?? 0; ; start += size) {
        let query = client.from(table).select('*');
        for (const { column, operator, value } of options.filters ?? []) {
          if (operator === 'in') query = query.in(column, value as string[]);
          else if (operator === 'gt') query = query.gt(column, value);
          else query = query.eq(column, value);
        }
        if (options.order) query = query.order(options.order, { ascending: !options.descending });
        if (options.thenOrder) query = query.order(options.thenOrder, { ascending: true });
        const { data, error } = await query.range(start, start + size - 1);
        if (error) throw new Error(error.message);
        records.push(...(data as T[]));
        if (!options.all || data.length < size) return records;
      }
    },
    async rpc<T>(name: string, args: Record<string, unknown>) {
      const { data, error, status } = await client.rpc(name, args);
      if (error) throw new SaveError(error.message, status === 0 || status === 408 || status === 429 || status >= 500);
      return data as T;
    },
    async upload(path, file) {
      const { error } = await bucket.upload(path, file, { contentType: file.type, upsert: false });
      if (error) {
        const result = await bucket.createSignedUrl(path, 30);
        if (!result.data?.signedUrl) throw error;
      }
    },
    async evidence(path) {
      const { data, error } = await bucket.createSignedUrl(path, 60);
      if (error) throw error;
      return data.signedUrl;
    },
    async invite(email) {
      const { data, error } = await client.functions.invoke('invite-staff', { body: { email } });
      if (error) {
        const body = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
        throw new Error(body?.error ?? error.message);
      }
      return data.id;
    },
    listen(refresh) {
      const channel = client.channel('custody-updates');
      for (const table of ['documents','movements','suppliers','scrap_types','mills','parties','staff']) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, refresh);
      }
      channel.subscribe();
      return () => { void client.removeChannel(channel); };
    },
    async resetPassword(email) {
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + '/?password=1' });
      if (error) throw error;
    },
    async setPassword(password) {
      const { error } = await client.auth.updateUser({ password });
      if (error) throw error;
    },
  };
}


