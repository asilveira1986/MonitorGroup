/**
 * OCR (0228): tira o texto de fotos e de PDFs escaneados para a análise de documentos por regras, sem IA. Usa o
 * Tesseract instalado no container do worker (Dockerfile: tesseract-ocr + tesseract-ocr-por; poppler-utils para
 * transformar as páginas do PDF em imagem). O Tesseract detecta e corrige sozinho a foto de lado ou de cabeça para baixo
 * (--psm 1, com detecção de orientação).
 *
 * Sem os programas instalados (ex.: rodando local sem eles), devolve null e a análise segue sem OCR.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Gate } from './gate.js';
import { logger } from './logger.js';

/** Um OCR por vez: usa bastante CPU. */
const gate = new Gate(1);
const OCR_TIMEOUT_MS = 90_000;
/** PDF escaneado: só as primeiras páginas (intimações e notificações cabem nelas). */
export const MAX_OCR_PAGES = 4;

let missing = false;

function run(cmd: string, args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), OCR_TIMEOUT_MS);
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`${cmd} saiu com código ${code}`));
    });
    child.stdin.on('error', () => {}); // processo encerrado antes de ler tudo
    child.stdin.end(input ?? null);
  });
}

function notInstalled(err: unknown): boolean {
  if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return false;
  if (!missing) logger.warn('OCR: tesseract/pdftoppm não instalados no worker; fotos e PDFs escaneados ficam sem leitura');
  missing = true;
  return true;
}

/** Texto de uma imagem (JPEG, PNG, WEBP...). null = OCR indisponível ou falhou. */
export async function ocrImage(buffer: Buffer): Promise<string | null> {
  if (missing) return null;
  return gate.run(async () => {
    try {
      const out = await run('tesseract', ['stdin', 'stdout', '-l', 'por', '--psm', '1'], buffer);
      return out.toString('utf8');
    } catch (err) {
      if (!notInstalled(err)) logger.warn({ err }, 'OCR: falha ao ler a imagem');
      return null;
    }
  });
}

/** Texto de um PDF escaneado: cada página (até MAX_OCR_PAGES) vira imagem e passa pelo OCR. */
export async function ocrPdf(buffer: Buffer): Promise<string | null> {
  if (missing) return null;
  return gate.run(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocr-'));
    try {
      await writeFile(join(dir, 'in.pdf'), buffer);
      await run('pdftoppm', ['-r', '200', '-gray', '-png', '-l', String(MAX_OCR_PAGES), join(dir, 'in.pdf'), join(dir, 'p')]);
      const pages = (await readdir(dir)).filter((f) => f.startsWith('p') && f.endsWith('.png')).sort();
      const texts: string[] = [];
      for (const page of pages) {
        const out = await run('tesseract', ['stdin', 'stdout', '-l', 'por', '--psm', '1'], await readFile(join(dir, page)));
        texts.push(out.toString('utf8'));
      }
      return texts.join('\n');
    } catch (err) {
      if (!notInstalled(err)) logger.warn({ err }, 'OCR: falha ao ler o PDF escaneado');
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
