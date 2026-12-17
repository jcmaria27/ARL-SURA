export type ActiveView =
  | 'roster'
  | 'queue'
  | 'merge_pdf'
  | 'resumes'
  | 'voice_zip'
  | 'automation'
  | 'reports';

export type DocumentType = 'CC' | 'CE' | 'TI' | 'PT' | 'PA' | 'NIT';

export type WorkerStatus = 'pendiente' | 'descargado' | 'sin_afiliacion' | 'error';

export type ConsultationKind =
  | 'arl_sura'
  | 'arl_manual'
  | 'hv_search'
  | 'hv_manual'
  | 'datos_actualizados';

export type ConsultationResultStatus =
  | 'descargado'
  | 'sin_afiliacion'
  | 'error'
  | 'actualizado';

export interface WorkerRecord {
  id: string;
  nombre: string;
  tipoDoc: DocumentType;
  documento: string;
  estado: WorkerStatus;
  observacion: string;
  lista?: string;
  pdfFileName?: string;
  pdfSize?: number;
  arlPeriod?: string;
  arlVersion?: number;
  lastSearchedAt?: string;
  hvFileName?: string;
  hvSize?: number;
  hvUpdatedAt?: string;
  updatedAt: string;
}

export interface ConsultationRecord {
  id: string;
  workerDocId: string;
  workerId: string;
  workerName: string;
  documento: string;
  kind: ConsultationKind;
  resultStatus: ConsultationResultStatus;
  fileName: string;
  fileSize: number;
  summary: string;
  timestamp: string;
}

export interface SessionEvent {
  id: string;
  timestamp: string;
  action: string;
  detail: string;
}

export interface AutomationSelectors {
  tipoConsulta: string;
  tipoDocumento: string;
  numeroDocumento: string;
  botonConsultar: string;
  botonModalOk: string;
  botonDescargar: string;
}

export interface AutomationConfig {
  portalUrl: string;
  excelInputName: string;
  reportOutputName: string;
  outputFolder: string;
  pauseSeconds: number;
  downloadTimeoutSeconds: number;
  tipoConsultaValue: string;
  headless: boolean;
  waitForCaptcha: boolean;
  skipExisting: boolean;
  autoAcceptDialogs: boolean;
  organizeByMonth: boolean;
  organizeByWorkerSubfolder: boolean;
  selectors: AutomationSelectors;
}

export const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = {
  portalUrl: 'https://www.arlsura.com/index.php/com-es-afiliado?tmpl=component',
  excelInputName: 'personal_arl.xlsx',
  reportOutputName: 'Reporte_Estado_ARL.xlsx',
  outputFolder: 'Certificados_ARL_SURA',
  pauseSeconds: 2,
  downloadTimeoutSeconds: 20,
  tipoConsultaValue: 'persona',
  headless: false,
  waitForCaptcha: true,
  skipExisting: true,
  autoAcceptDialogs: true,
  organizeByMonth: true,
  organizeByWorkerSubfolder: false,
  selectors: {
    tipoConsulta: 'select[name="tipo_consulta"]',
    tipoDocumento: 'select[name="tipo_doc"]',
    numeroDocumento: 'input[name="numero_doc"]',
    botonConsultar: 'button[type="submit"], input[type="submit"]',
    botonModalOk: 'button.confirm, button:has-text("OK"), button:has-text("Aceptar")',
    botonDescargar: 'form#frm_cert button, a:has-text("Descargar"), button:has-text("Certificado")',
  },
};

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  CC: 'Cédula de Ciudadanía',
  CE: 'Cédula de Extranjería',
  TI: 'Tarjeta de Identidad',
  PT: 'Permiso por Protección Temporal',
  PA: 'Pasaporte',
  NIT: 'NIT',
};

export const STATUS_LABELS: Record<WorkerStatus, string> = {
  pendiente: 'Pendiente',
  descargado: 'Descargado OK',
  sin_afiliacion: 'Sin afiliación',
  error: 'Error / Revisar',
};

export interface DiscoveredControl {
  tag: string;
  id: string;
  name: string;
  type: string;
  label: string;
  suggestedSelector: string;
  options?: Array<{ value: string; text: string }>;
  src?: string;
}

export interface SuraInspectionResult {
  reachable: boolean;
  httpStatus: number;
  targetLabel: string;
  requestedUrl: string;
  finalUrl: string;
  contentType: string;
  title: string;
  hasCaptcha: boolean;
  captchaHints: string[];
  controls: DiscoveredControl[];
  error?: string;
  inspectedAt: string;
}

export interface ResumeRequestPerson {
  id: string;
  nombre: string;
  tipoDoc: DocumentType;
  documento: string;
  terminosBusqueda: string[];
}

export interface ResumeCandidate {
  id: string;
  source: 'drive' | 'local';
  fileName: string;
  mimeType: string;
  size?: number;
  webViewLink?: string;
  driveFileId?: string;
  localFile?: File;
  matchScore: number;
  matchReason: string;
}

export interface ResumeSearchRow {
  person: ResumeRequestPerson;
  status: 'searching' | 'found' | 'not_found' | 'error';
  candidates: ResumeCandidate[];
  selectedCandidateId: string | null;
  errorMessage?: string;
}
