"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  ServerCrash,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { timeAgo } from "@/lib/format";

type Status =
  | { kind: "loading" }
  | { kind: "no-table"; message: string }
  | { kind: "never" }
  | { kind: "offline"; lastSeen: string }
  | {
      kind: "online";
      lastSeen: string;
      whatsappVersion: string | null;
      duplicate: string | null;
      workerVersion: string | null;
      followup: FollowupSweep | null;
      /** hora da consulta (para saber há quanto tempo foi a última reavaliação) */
      checkedAt: number;
    };

/** Reavaliação das pendências das conversas, informada pelo worker no sinal de vida (0206). */
type FollowupSweep = {
  rules: number;
  columns?: boolean;
  lastAt: string | null;
  lastDurationMs?: number;
  evaluated: number;
  remaining: number;
  groups: number;
  failures: number;
};

const OFFLINE_AFTER_MS = 70_000;

/** Mostra se o worker do WhatsApp (Railway) está no ar. */
export function WorkerStatus({
  onChange,
}: {
  onChange?: (online: boolean | null) => void;
}) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });

  useEffect(() => {
    const supabase = createClient();
    let alive = true;
    const load = async () => {
      // 0228: pela função do banco, que não devolve as sessões (números de WhatsApp de todas as empresas)
      const { data: rows, error } = (await supabase.rpc("worker_status_view")) as {
        data: { id: string; last_seen_at: string; whatsapp_version: string | null; version: string | null; info: unknown }[] | null;
        error: { message: string } | null;
      };
      if (!alive) return;
      const data = rows?.find((r) => r.id === "main");
      // outra cópia do worker aguardando a vez (2 réplicas, deploy em andamento ou worker rodando no computador)
      const standby = rows?.find(
        (r) =>
          r.id === "standby" &&
          Date.now() - new Date(r.last_seen_at).getTime() < OFFLINE_AFTER_MS,
      );
      const duplicate = standby
        ? String(
            (standby.info as { host?: string } | null)?.host ??
              "outro servidor",
          )
        : null;
      let next: Status;
      if (error) next = { kind: "no-table", message: error.message };
      else if (!data) next = { kind: "never" };
      else if (
        Date.now() - new Date(data.last_seen_at).getTime() >
        OFFLINE_AFTER_MS
      )
        next = { kind: "offline", lastSeen: data.last_seen_at };
      else
        next = {
          kind: "online",
          lastSeen: data.last_seen_at,
          whatsappVersion: data.whatsapp_version,
          duplicate,
          workerVersion: (data as { version?: string | null }).version ?? null,
          followup: ((data.info as { followup?: FollowupSweep } | null)?.followup ?? null) as FollowupSweep | null,
          checkedAt: Date.now(),
        };
      setStatus(next);
      onChange?.(
        next.kind === "online" ? true : next.kind === "no-table" ? null : false,
      );
    };
    void load();
    const id = setInterval(() => void load(), 10_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [onChange]);

  if (status.kind === "loading") {
    return (
      <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-4 py-3 text-sm text-ink-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Verificando o worker do
        WhatsApp…
      </div>
    );
  }

  if (status.kind === "online") {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-good/10 px-4 py-3 text-sm text-good-ink">
          <CheckCircle2 className="h-4 w-4" />
          <span className="font-medium">Worker do WhatsApp no ar</span>
          <span className="text-xs opacity-80">
            · último sinal {timeAgo(status.lastSeen)}
            {status.whatsappVersion &&
              ` · WhatsApp Web ${status.whatsappVersion}`}
          </span>
        </div>
        <FollowupLine version={status.workerVersion} sweep={status.followup} now={status.checkedAt} />
        {status.duplicate && (
          <div className="flex gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" />
            <div>
              <p className="font-semibold">
                Há outra cópia do worker ligada ({status.duplicate})
              </p>
              <p className="mt-1 text-ink-2">
                Ela está aguardando e não se conecta ao WhatsApp. Se não for um
                deploy em andamento, desligue a cópia extra: deixe{" "}
                <strong>1 réplica</strong> no Railway e não rode o worker no seu
                computador com as mesmas variáveis. Duas cópias com a mesma
                sessão fazem o WhatsApp derrubar a conexão (erro 428).
              </p>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (status.kind === "no-table") {
    return (
      <div className="flex gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" />
        <div>
          <p className="font-semibold">Não foi possível verificar o worker</p>
          <p className="mt-1 text-ink-2">
            Execute o script{" "}
            <code>supabase/migrations/0005_worker_status.sql</code> no SQL
            Editor do Supabase para ativar este diagnóstico.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-3 rounded-xl border border-critical/40 bg-critical/10 px-4 py-3 text-sm">
      <ServerCrash className="mt-0.5 h-4 w-4 shrink-0 text-critical-ink" />
      <div>
        <p className="font-semibold text-critical-ink">
          {status.kind === "never"
            ? "O worker do WhatsApp ainda não se conectou ao banco"
            : `O worker do WhatsApp está fora do ar (último sinal ${timeAgo(status.lastSeen)})`}
        </p>
        <p className="mt-1 text-ink-2">
          É ele que gera o QR code. Sem ele, a conexão fica parada em
          &quot;Gerando QR code…&quot;. No Railway, confira:
        </p>
        <ol className="mt-1 list-inside list-decimal space-y-0.5 text-ink-2">
          <li>
            O serviço está com status <strong>Active/Online</strong> e o log
            mostra <code>worker do MonitorGroup no ar</code>.
          </li>
          <li>
            <strong>Settings › Root Directory</strong> = <code>worker</code>.
          </li>
          <li>
            <strong>Variables</strong>: <code>SUPABASE_URL</code> (a mesma
            Project URL do painel) e <code>SUPABASE_SERVICE_ROLE_KEY</code>{" "}
            (chave <em>service_role</em>/secret, não a anon).
          </li>
          <li>Depois de alterar variáveis, faça um novo deploy.</li>
        </ol>
      </div>
    </div>
  );
}

const SWEEP_STALE_MS = 15 * 60_000;

/**
 * Prova de que as regras de pendência estão rodando: versão do worker, versão das regras, quando foi a última reavaliação e
 * quantas conversas ainda esperam o recálculo. Avisa quando a reavaliação parou.
 */
function FollowupLine({ version, sweep, now }: { version: string | null; sweep: FollowupSweep | null; now: number }) {
  if (!sweep) {
    return (
      <p className="rounded-xl bg-surface-2 px-4 py-2 text-xs text-ink-2">
        Pendências das conversas: o worker ainda não informou a reavaliação (publique a versão mais nova do worker).
        {version && ` Versão do worker: ${version}.`}
      </p>
    );
  }
  const last = sweep.lastAt ? now - new Date(sweep.lastAt).getTime() : null;
  const stopped = last === null || last > SWEEP_STALE_MS;
  return (
    <div className={`rounded-xl px-4 py-2 text-xs ${stopped ? "border border-warning/40 bg-warning/10 text-warning-ink" : "bg-surface-2 text-ink-2"}`}>
      <p>
        <span className="font-medium text-ink">Pendências das conversas:</span> regras versão {sweep.rules}
        {version && ` · worker ${version}`}
        {sweep.lastAt ? ` · última reavaliação ${timeAgo(sweep.lastAt)}` : " · ainda sem reavaliação desde que o worker subiu"}
        {sweep.lastAt && ` (${sweep.evaluated} recalculada${sweep.evaluated === 1 ? "" : "s"} de ${sweep.groups} conversas)`}
        {sweep.remaining > 0 && ` · ${sweep.remaining} aguardando recálculo`}
        {sweep.failures > 0 && ` · ${sweep.failures} falha${sweep.failures === 1 ? "" : "s"} no último ciclo`}
        {sweep.columns === false && " · falta rodar o script 0206 no banco"}
      </p>
      {stopped && (
        <p className="mt-1 font-semibold">
          A reavaliação das pendências não roda há mais de 15 minutos. Confira o worker no Railway.
        </p>
      )}
    </div>
  );
}
