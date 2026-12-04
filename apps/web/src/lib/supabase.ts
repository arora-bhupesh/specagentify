import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { webEnv } from '@/config/env';

let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (webEnv.VITE_DISABLE_AUTH) {
    return null;
  }
  if (!client) {
    client = createClient(webEnv.VITE_SUPABASE_URL!, webEnv.VITE_SUPABASE_ANON_KEY!);
  }
  return client;
}
