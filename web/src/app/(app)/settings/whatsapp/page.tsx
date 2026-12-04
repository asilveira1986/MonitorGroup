import { AdminNotice } from '@/components/admin-notice';
import { appSettings } from '@/lib/app-settings';
import { requireProfile } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import type { ConnectionPeriod } from '@/lib/connection-history';
import type { AppSettings, Instance } from '@/lib/types';
import { MediaSettings, type MediaUsage } from '../media-settings';
import { ConnectionHistory } from './connection-history';
import { SendTiming } from './send-timing';
import { RealtimeLog, type RealtimeLogRow, type RealtimeReasonRow } from './realtime-log';
import type { SendTimingRow } from '@/lib/send-timing';
import { InstancesPanel } from './instances';

export default async function WhatsAppSettingsPage() {
  const profile = await requireProfile();
  const supabase = await createClient();
  const [{ data }, { data: settings }, { data: usage }, { data: sectors }, { data: history, error: historyError }, timing, rtLog, rtReasons] = await Promise.all([
    supabase.from('whatsapp_instances').select('*').order('created_at'),
    appSettings(),
    supabase.rpc('media_usage'),
    supabase.from('sectors').select('id, name').order('name'),
    // períodos fora do ar dos números (0195): só administradores leem
    supabase.from('whatsapp_connection_log').select('id, instance_id, started_at, ended_at, reason').order('started_at', { ascending: false }).limit(200),
    // medição do atraso no envio (0203): só administradores; sem o script a função não existe
    profile.role === 'admin' ? supabase.rpc('private_send_timing_stats', { p_hours: 24 }) : Promise.resolve({ data: null, error: null }),
    // quedas do tempo real nos navegadores (0204): só administradores
    profile.role === 'admin' ? supabase.rpc('realtime_client_log_stats', { p_hours: 24 }) : Promise.resolve({ data: null, error: null }),
    // motivo das quedas (0214): sem o script a função não existe e o quadro some só essa parte
    profile.role === 'admin' ? supabase.rpc('realtime_client_log_details', { p_hours: 24 }) : Promise.resolve({ data: null, error: null }),
  ]);
  const instances = (data ?? []) as Instance[];
  const now = new Date().getTime();

  return (
    <div className="space-y-4">
      {profile.role !== 'admin' && <AdminNotice />}
      <InstancesPanel initial={instances} isAdmin={profile.role === 'admin'} sectors={(sectors ?? []) as { id: string; name: string }[]} />
      {profile.role === 'admin' && !historyError && (
        <ConnectionHistory periods={(history ?? []) as ConnectionPeriod[]} instances={instances} timeZone={settings?.timezone} now={now} />
      )}
      {profile.role === 'admin' && !timing.error && <SendTiming rows={(timing.data ?? []) as SendTimingRow[]} />}
      {profile.role === 'admin' && !rtLog.error && <RealtimeLog rows={(rtLog.data ?? []) as RealtimeLogRow[]} reasons={rtReasons.error ? null : ((rtReasons.data ?? []) as RealtimeReasonRow[])} />}
      {settings && (
        <MediaSettings settings={settings as AppSettings} usage={(usage as MediaUsage | null) ?? null} disabled={profile.role !== 'admin'} />
      )}
    </div>
  );
}
