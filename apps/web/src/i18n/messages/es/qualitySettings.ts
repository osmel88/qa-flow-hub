export const qualitySettings = {
  'qualitySettings.title': 'Configuración de calidad',
  'qualitySettings.description':
    'Las reglas que usa este proyecto para la preparación de releases, la detección de tests inestables y las métricas de QA, junto con la configuración de riesgo, gaps de cobertura y revisión. Los cambios se aplican a partir de ahora: los snapshots de readiness ya guardados conservan la configuración con la que se calcularon.',
  'qualitySettings.status.defaults': 'Usa los valores por defecto: todavía no se ha cambiado nada.',
  'qualitySettings.status.custom': 'Versión {version}, guardada el {date} por {user}.',
  'qualitySettings.readOnly':
    'Puedes ver esta configuración; para cambiarla necesitas el permiso de gestión de riesgo.',
  'qualitySettings.default': 'Por defecto: {value}',
  'qualitySettings.range': 'Permitido: de {min} a {max}.',
  'qualitySettings.integer': 'Usa un número entero.',
  'qualitySettings.save': 'Guardar configuración',
  'qualitySettings.saving': 'Guardando…',
  'qualitySettings.saved': 'Configuración guardada (versión {version}).',
  'qualitySettings.restoreDefaults': 'Rellenar con los valores por defecto',
  'qualitySettings.conflict':
    'Otra persona ha cambiado la configuración mientras tanto. Recarga la página y vuelve a aplicar tu cambio.',
  'qualitySettings.failed': 'No se ha podido guardar la configuración.',
  'qualitySettings.invalid': 'Corrige los valores marcados antes de guardar.',
  'qualitySettings.section.readiness': 'Preparación de la release',
  'qualitySettings.section.readinessHelp':
    'Cuándo una release es GO, GO CON RIESGOS, NO-GO o no tiene datos suficientes. Los planes y ciclos se marcan como obligatorios en su propia página: uno obligatorio sin terminar bloquea; uno opcional solo avisa.',
  'qualitySettings.readiness.minVerdicts': 'Veredictos mínimos',
  'qualitySettings.readiness.minVerdictsHelp':
    'Resultados pasados, fallidos y bloqueados necesarios para que readiness pueda decir GO; por debajo, la decisión es DATOS INSUFICIENTES.',
  'qualitySettings.readiness.maxFailedRate': 'Tasa de fallos máxima (%)',
  'qualitySettings.readiness.maxFailedRateHelp':
    'Una tasa de fallos por encima de este porcentaje es un bloqueante (NO-GO).',
  'qualitySettings.readiness.gateEnvironment': 'Entorno de las quality gates',
  'qualitySettings.readiness.gateEnvironmentHelp':
    'Readiness evalúa las quality gates de este entorno. Sin entorno, solo cuentan las gates que se aplican a todos los entornos.',
  'qualitySettings.readiness.gateEnvironmentNone': 'Ninguno (gates de todo el proyecto)',
  'qualitySettings.readiness.gateEnvironmentUnavailable':
    'El entorno configurado se archivó o eliminó: readiness muestra un bloqueante hasta que se elija otro.',
  'qualitySettings.readiness.severities': 'Avisos que deben bloquear',
  'qualitySettings.readiness.severitiesHelp':
    'Por defecto cada uno es un aviso (GO CON RIESGOS); márcalo como bloqueante para que sea un NO-GO. Las gates obligatorias fallidas, los defectos blocker/critical, la tasa de fallos, los planes y ciclos obligatorios y los gaps de cobertura críticos bloquean siempre.',
  'qualitySettings.severity.warning': 'Aviso',
  'qualitySettings.severity.blocker': 'Bloqueante',
  'qualitySettings.reason.required_gate_pending': 'Una quality gate obligatoria está pendiente',
  'qualitySettings.reason.optional_gate_failed': 'Ha fallado una quality gate opcional',
  'qualitySettings.reason.high_defects_open': 'Hay defectos major abiertos',
  'qualitySettings.reason.defects_reopened': 'Se han reabierto defectos',
  'qualitySettings.reason.tests_failed': 'Han fallado casos de prueba',
  'qualitySettings.reason.tests_blocked': 'Hay casos de prueba bloqueados',
  'qualitySettings.reason.executions_pending': 'Hay casos de prueba sin ejecutar',
  'qualitySettings.reason.flaky_tests':
    'Casos inestables, sospechosos o que fallan de forma repetida',
  'qualitySettings.reason.exploratory_incomplete': 'Hay sesiones exploratorias sin terminar',
  'qualitySettings.reason.findings_open': 'Hay hallazgos exploratorios de bug sin defecto',
  'qualitySettings.section.flaky': 'Detección de tests inestables',
  'qualitySettings.section.flakyHelp':
    'Cómo lee el clasificador los últimos resultados de cada caso de prueba. El algoritmo no cambia, solo sus números.',
  'qualitySettings.flaky.window': 'Resultados considerados por caso',
  'qualitySettings.flaky.windowHelp': 'Solo se leen los últimos resultados pasados o fallidos.',
  'qualitySettings.flaky.minExecutions': 'Resultados mínimos',
  'qualitySettings.flaky.minExecutionsHelp':
    'Con menos resultados el caso tiene "datos insuficientes" y nunca es inestable. Como mucho, los resultados considerados.',
  'qualitySettings.flaky.minFlips': 'Cambios mínimos',
  'qualitySettings.flaky.minFlipsHelp':
    'Cambios entre pasado y fallido necesarios para considerar inestable un caso. Menos que los resultados considerados.',
  'qualitySettings.flaky.minFlipRate': 'Tasa mínima de cambios (0–1)',
  'qualitySettings.flaky.minFlipRateHelp':
    'Cambios divididos entre comparaciones; por ejemplo, 0,25 = cambia uno de cada cuatro resultados.',
  'qualitySettings.flaky.failingTail': 'Fallos seguidos para "falla siempre"',
  'qualitySettings.flaky.failingTailHelp':
    'Un caso que no es inestable y falla tantas veces seguidas es un fallo estable. Como mucho, los resultados considerados.',
  'qualitySettings.flaky.notAboveWindow':
    'No puede superar los resultados considerados ({window}).',
  'qualitySettings.flaky.belowWindow': 'Debe ser menor que los resultados considerados ({window}).',
  'qualitySettings.section.qaMetrics': 'Métricas de QA',
  'qualitySettings.section.qaMetricsHelp':
    'Cuándo el panel muestra un porcentaje en lugar de "no hay datos suficientes" y con qué periodo se abre.',
  'qualitySettings.qaMetrics.minVerdicts': 'Veredictos mínimos para las tasas',
  'qualitySettings.qaMetrics.minVerdictsHelp':
    'Las tasas de pasados, fallidos y bloqueados se ocultan por debajo de estos veredictos.',
  'qualitySettings.qaMetrics.minExecutedForDensity':
    'Casos ejecutados mínimos para la densidad de defectos',
  'qualitySettings.qaMetrics.minExecutedForDensityHelp':
    'La densidad de defectos se oculta por debajo de estos casos ejecutados.',
  'qualitySettings.qaMetrics.defaultWindowDays': 'Periodo por defecto (días)',
  'qualitySettings.qaMetrics.defaultWindowDaysHelp':
    'Se usa cuando no se eligen fechas; también es la ventana de ejecución de la tendencia de calidad.',
  'qualitySettings.section.alerts': 'Alertas de calidad',
  'qualitySettings.section.alertsHelp':
    'Cuándo el proyecto envía notificaciones operativas. Cada persona puede desactivarlas en su perfil.',
  'qualitySettings.alerts.acceptanceExpiryNoticeDays': 'Aviso de caducidad de aceptaciones (días)',
  'qualitySettings.alerts.acceptanceExpiryNoticeDaysHelp':
    'Cuántos días antes de que caduque una aceptación temporal de un gap se avisa a quien la aceptó (o a quienes gestionan el riesgo).',
  'qualitySettings.alerts.reviewStaleDays': 'Revisión atrasada a partir de (días)',
  'qualitySettings.alerts.reviewStaleDaysHelp':
    'Una revisión de caso de prueba abierta se recuerda a sus revisores pendientes y a quien la envió pasados estos días.',
  'qualitySettings.section.other': 'Riesgo, gaps de cobertura y revisión',
  'qualitySettings.section.otherHelp':
    'Estas configuraciones mantienen sus propios formularios y permisos; se muestran aquí para tener todas las reglas de calidad del proyecto en un solo lugar.',
} as const;
