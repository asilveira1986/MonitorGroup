/**
 * Rótulos da análise de documentos por IA (0226). A lista de tipos é a mesma de `worker/src/document-ai-core.ts`
 * (DOCUMENT_KINDS / DOCUMENT_KIND_LABEL): mude as duas juntas.
 */
export const DOCUMENT_KIND_LABEL: Record<string, string> = {
  atestado: 'Atestado médico',
  comprovante_pagamento: 'Comprovante de pagamento',
  boleto: 'Boleto',
  nota_fiscal: 'Nota fiscal',
  contrato: 'Contrato',
  documento_pessoal: 'Documento pessoal',
  orcamento: 'Orçamento',
  pedido: 'Pedido',
  relatorio: 'Relatório',
  intimacao: 'Intimação',
  citacao: 'Citação',
  decisao_judicial: 'Decisão judicial',
  notificacao: 'Notificação',
  peticao: 'Petição',
  juridico_outro: 'Outro documento jurídico',
  foto: 'Foto',
  outro: 'Outro documento',
};

/** Documentos jurídicos (têm processo, prazo e audiência). */
export const LEGAL_KINDS = ['intimacao', 'citacao', 'decisao_judicial', 'notificacao', 'peticao', 'juridico_outro'];

/** Pseudotipo da lista de alertas: arquivo ilegível ou incompleto. */
export const ALERT_UNREADABLE = 'ilegivel';
