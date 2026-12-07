/**
 * Prazo de documentos jurídicos (0226): conta o prazo informado numa intimação/citação a partir da data de ciência.
 *
 * Regras (CPC): o dia do começo fica de fora; prazo em dias úteis pula sábados, domingos, feriados nacionais e o recesso
 * de 20/12 a 20/01 (art. 220); prazo em dias corridos que termina em dia sem expediente vai para o próximo dia útil.
 * Feriados estaduais, municipais e do tribunal NÃO entram: o resultado é uma estimativa e a demanda diz isso.
 * Datas como texto 'AAAA-MM-DD', sem fuso.
 */

const DAY = 86_400_000;
const toTime = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const toIso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Data válida no formato AAAA-MM-DD? */
export function validIsoDate(s: string | null | undefined): s is string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = toTime(s);
  return !Number.isNaN(t) && toIso(t) === s;
}

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const holidayCache = new Map<number, Set<string>>();

/** Feriados nacionais e dias sem expediente forense em todo o país (Carnaval, Sexta-feira Santa, Corpus Christi). */
export function nationalHolidays(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const fixed = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].map((md) => `${year}-${md}`);
  const e = toTime(easter(year));
  const moving = [-48, -47, -2, 60].map((offset) => toIso(e + offset * DAY)); // Carnaval (seg e ter), Sexta-feira Santa, Corpus Christi
  const set = new Set([...fixed, ...moving]);
  holidayCache.set(year, set);
  return set;
}

/** Recesso forense: 20 de dezembro a 20 de janeiro (prazos processuais suspensos). */
export function inRecess(iso: string): boolean {
  const md = iso.slice(5);
  return md >= '12-20' || md <= '01-20';
}

/** Dia com expediente (sem fim de semana nem feriado nacional). */
export function isBusinessDay(iso: string): boolean {
  const dow = new Date(toTime(iso)).getUTCDay();
  return dow !== 0 && dow !== 6 && !nationalHolidays(+iso.slice(0, 4)).has(iso);
}

/** Último dia do prazo. */
export function countDeadline(startIso: string, days: number, kind: 'uteis' | 'corridos'): string {
  let t = toTime(startIso);
  if (kind === 'uteis') {
    let left = days;
    while (left > 0) {
      t += DAY;
      const iso = toIso(t);
      if (isBusinessDay(iso) && !inRecess(iso)) left -= 1;
    }
    return toIso(t);
  }
  t += days * DAY;
  while (!isBusinessDay(toIso(t))) t += DAY;
  return toIso(t);
}

export type LegalInfo = {
  data_ciencia: string;
  prazo_dias: number;
  prazo_tipo: 'uteis' | 'corridos' | 'nenhum';
  data_limite: string;
  audiencia: string;
};

export type Deadline = {
  /** dia final (AAAA-MM-DD) */
  date: string;
  /** 'documento' = data escrita no documento; 'calculado' = contado aqui; 'audiencia' = data da audiência */
  basis: 'documento' | 'calculado' | 'audiencia';
  /** texto para a demanda */
  text: string;
};

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Prazo da demanda: a data-limite escrita no documento; senão o prazo contado da ciência (ou do recebimento, se o
 * documento não traz a data); senão a data da audiência.
 */
export function legalDeadline(j: LegalInfo, receivedIso: string): Deadline | null {
  if (validIsoDate(j.data_limite)) {
    return { date: j.data_limite, basis: 'documento', text: `Prazo: até ${br(j.data_limite)} (data informada no documento)` };
  }
  if (j.prazo_tipo !== 'nenhum' && Number.isInteger(j.prazo_dias) && j.prazo_dias > 0 && j.prazo_dias <= 365) {
    const fromDoc = validIsoDate(j.data_ciencia) && j.data_ciencia <= receivedIso;
    const start = fromDoc ? j.data_ciencia : receivedIso;
    const date = countDeadline(start, j.prazo_dias, j.prazo_tipo);
    const unit = j.prazo_tipo === 'uteis' ? 'dias úteis' : 'dias corridos';
    return {
      date,
      basis: 'calculado',
      text: `Prazo estimado: ${br(date)} (${j.prazo_dias} ${unit} a partir de ${br(start)}${fromDoc ? '' : ', data do recebimento'}; confira feriados locais e a data de ciência)`,
    };
  }
  const hearing = j.audiencia.slice(0, 10);
  if (validIsoDate(hearing)) {
    const time = /T(\d{2}:\d{2})/.exec(j.audiencia)?.[1];
    return { date: hearing, basis: 'audiencia', text: `Audiência: ${br(hearing)}${time ? ` às ${time}` : ''}` };
  }
  return null;
}
