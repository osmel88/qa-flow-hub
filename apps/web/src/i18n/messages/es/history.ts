/** Snapshots históricos y tendencias (S8-F2). */
export const history = {
  'history.snapshots.title': 'Snapshots de preparación',
  'history.snapshots.description':
    'Evidencia de preparación congelada: se captura automáticamente al publicar la release y a petición mientras está abierta. Un snapshot nunca cambia.',
  'history.snapshots.none': 'Todavía no se ha capturado ningún snapshot.',
  'history.snapshots.publishedWithout':
    'Esta release se publicó antes de que existieran los snapshots de preparación: no hay evidencia guardada de su publicación.',
  'history.snapshots.capture': 'Capturar snapshot',
  'history.snapshots.captured': 'Snapshot capturado.',
  'history.snapshots.trigger': 'Origen',
  'history.snapshots.trigger.released': 'Publicación',
  'history.snapshots.trigger.manual': 'Manual',
  'history.snapshots.capturedAt': 'Capturado',
  'history.snapshots.capturedBy': 'Por',
  'history.snapshots.decision': 'Decisión',
  'history.snapshots.counts': 'Bloqueos / avisos',
  'history.snapshots.open': 'Abrir informe',
  'history.snapshots.printTitle': 'Snapshot de preparación',
  'history.snapshots.frozen':
    'Snapshot ({trigger}) capturado el {date} por {user}. No cambia con los datos posteriores.',
  'history.snapshots.incompatible':
    'Este snapshot lo escribió una versión más reciente; pueden faltar secciones.',
  'history.snapshots.settings': 'Configuración vigente',
  'history.snapshots.quality':
    'Configuración de calidad versión {version}: al menos {minVerdicts} veredictos, tasa de fallos como máximo del {maxFailedRate}%.',
  'history.snapshots.qualityDefaults':
    'Configuración de calidad: valores por defecto (al menos {minVerdicts} veredictos, tasa de fallos como máximo del {maxFailedRate}%).',
  'history.snapshots.qualityUnknown':
    'Configuración de calidad: no registrada (capturado antes de que existiera la configuración de calidad del proyecto).',
  'history.snapshots.settingsLine':
    'Ventana de ejecución reciente: {days} días · blocked cuenta como evidencia: {blocked} · revisión de casos obligatoria: {review}',
  'history.yes': 'sí',
  'history.no': 'no',
  'history.gapTrend.title': 'Tendencia de huecos de cobertura',
  'history.gapTrend.description':
    'Huecos abiertos al final de cada día, reconstruidos a partir del histórico de huecos. El histórico empieza con el despliegue de esta funcionalidad; los días anteriores no se reconstruyen.',
  'history.gapTrend.none':
    'Todavía no hay histórico. La primera pasada registra los huecos actuales como punto de partida.',
  'history.trackedSince': 'Con histórico desde {date}.',
  'history.gapTrend.date': 'Día',
  'history.gapTrend.total': 'Abiertos',
  'history.gapTrend.critical': 'Críticos',
  'history.gapTrend.high': 'Altos',
  'history.gapTrend.accepted': 'Aceptados',
  'history.gapTrend.opened': 'Nuevos',
  'history.gapTrend.resolved': 'Resueltos',
  'history.gapHistory.show': 'Histórico',
  'history.gapHistory.hide': 'Ocultar histórico',
  'history.gapHistory.none': 'No hay eventos desde que empezó el histórico.',
  'history.gapHistory.from': '(antes {type})',
  'history.gapHistory.event.baseline': 'Existía al empezar el histórico',
  'history.gapHistory.event.opened': 'Abierto',
  'history.gapHistory.event.changed': 'Cambiado',
  'history.gapHistory.event.accepted': 'Aceptado',
  'history.gapHistory.event.revoked': 'Aceptación revocada',
  'history.gapHistory.event.expired': 'Aceptación caducada',
  'history.gapHistory.event.resolved': 'Resuelto',
  'history.quality.title': 'Tendencia de calidad',
  'history.quality.description':
    'Solo se guarda un punto cuando cambian las métricas de calidad o la configuración del proyecto. No hay datos anteriores al despliegue de esta funcionalidad.',
  'history.quality.none': 'Todavía no hay histórico de calidad.',
  'history.quality.chart': 'Tasa de éxito y cobertura de requisitos por día',
  'history.quality.passRate': 'Tasa de éxito',
  'history.quality.coverage': 'Cobertura de requisitos',
  'history.quality.recordedAt': 'Registrado',
  'history.quality.gaps': 'Huecos abiertos',
  'history.quality.criticalUncovered': 'Críticos sin cobertura',
  'history.quality.openDefects': 'Defectos abiertos',
  'history.quality.flaky': 'Flaky',
  'history.quality.riskCritical': 'Elementos de riesgo crítico',
  'history.quality.readiness': 'Snapshots de preparación del periodo',
  'history.quality.release': 'Release',
};
