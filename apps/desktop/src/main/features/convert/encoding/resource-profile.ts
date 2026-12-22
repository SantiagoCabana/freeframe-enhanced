'use strict';

const os = require('os');
const preferencesRepo = require('../../../core/db/preferences.repo');

export type ConversionProfile = 'balanced' | 'turbo';

export interface ResourcePlan {
  profile: ConversionProfile;
  logicalCpus: number;
  cpuBudget: number;
  encoderThreads: number[];
  filterThreads: number | null;
  lowPriority: boolean;
  accelerated: boolean;
}

const PREFERENCE_KEY = 'conversion.resourceProfile';
const TURBO_RESET_KEY = 'conversion.resourceProfile.turboReset';
const BALANCED_SHARE = 0.40;

// Con tarjeta de video el cuello de botella no es codificar sino alimentarla:
// leer, decodificar y entregar frames. El 60 % alcanza de sobra para eso y
// deja el resto del equipo libre, que es lo que pidio el usuario cuando
// eligio turbo ("el cpu no es necesario que ocupe todo su capacidad").
const TURBO_GPU_SHARE = 0.60;

/**
 * Turbo es el valor por defecto.
 *
 * Antes era equilibrado porque se sospechaba de los drivers de video. Ya
 * descartado eso, el default deja de castigar a la tarjeta. Quien haya
 * elegido equilibrado conserva su eleccion: la preferencia guardada manda.
 */
function normalizeProfile(value: unknown): ConversionProfile {
  return value === 'balanced' ? 'balanced' : 'turbo';
}

function currentProfile(): ConversionProfile {
  try {
    return normalizeProfile(preferencesRepo.get(PREFERENCE_KEY, 'turbo'));
  } catch {
    return 'turbo';
  }
}

/**
 * Devuelve a turbo UNA sola vez, al estrenar esta version.
 *
 * Los equipos que ya venian con equilibrado guardado seguian convirtiendo al
 * 40 % aunque el default sea turbo, y de ahi venian los reportes de lentitud.
 * La marca garantiza que quien elija equilibrado despues conserve su eleccion:
 * esto no vuelve a ejecutarse nunca mas en esa instalacion.
 *
 * Nunca lanza: un fallo aca no puede impedir que la app abra.
 */
function applyTurboReset(): { applied: boolean; previous: ConversionProfile | null } {
  try {
    if (preferencesRepo.get(TURBO_RESET_KEY, false) === true) {
      return { applied: false, previous: null };
    }
    const stored = preferencesRepo.get(PREFERENCE_KEY, null);
    const previous = stored === null || stored === undefined ? null : normalizeProfile(stored);
    if (previous !== 'turbo') preferencesRepo.set(PREFERENCE_KEY, 'turbo');
    preferencesRepo.set(TURBO_RESET_KEY, true);
    return { applied: previous !== null && previous !== 'turbo', previous };
  } catch {
    return { applied: false, previous: null };
  }
}

function logicalCpuCount(): number {
  const total = (os.cpus() || []).length;
  return Math.max(1, total || 1);
}

/**
 * Reparte un presupuesto GLOBAL entre todos los codificadores x264 activos.
 * Nunca aplica el porcentaje a cada rendition por separado. x264 necesita al
 * menos un hilo por salida; si una máquina muy pequeña tiene menos presupuesto
 * que renditions, se usa ese mínimo técnico y la prioridad baja protege al SO.
 */
function distributeThreads(budget: number, encoders: number): number[] {
  if (encoders <= 0) return [];
  const safeBudget = Math.max(encoders, Math.floor(budget));
  const base = Math.floor(safeBudget / encoders);
  const remainder = safeBudget % encoders;
  return Array.from({ length: encoders }, (_, index) => base + (index < remainder ? 1 : 0));
}

/**
 * Calcula el plan de recursos de una conversion.
 *
 * `accelerated` cambia el plan por completo. Los frenos de este archivo se
 * escribieron pensando en libx264, que consume todo el CPU que le den; con un
 * codificador de hardware el CPU solo decodifica y escala, y aplicarle los
 * mismos frenos dejaba la tarjeta esperando frames. En particular un unico
 * hilo de filtros convertia el escalado en el cuello de botella de toda la
 * conversion.
 */
function buildResourcePlan(
  profile: ConversionProfile,
  encoderCount: number,
  total = logicalCpuCount(),
  accelerated = false
): ResourcePlan {
  const logicalCpus = Math.max(1, Math.floor(total));

  if (profile === 'turbo') {
    if (!accelerated) {
      return {
        profile,
        logicalCpus,
        cpuBudget: logicalCpus,
        encoderThreads: [],
        filterThreads: null,
        lowPriority: false,
        accelerated
      };
    }
    // La tarjeta codifica: el presupuesto entero queda para decodificar y
    // escalar, sin repartirlo con ningun encoder de software.
    const gpuBudget = Math.max(1, Math.floor(logicalCpus * TURBO_GPU_SHARE));
    return {
      profile,
      logicalCpus,
      cpuBudget: gpuBudget,
      encoderThreads: [],
      filterThreads: gpuBudget,
      lowPriority: false,
      accelerated
    };
  }

  // floor mantiene el uso en o por debajo del 40 %. En un CPU de 20 hilos:
  // 8 para FreeFrame y 12 libres para navegador, sistema y otras aplicaciones.
  // El 40 % (antes 60 %) deja margen real para seguir trabajando mientras
  // convierte, que es la condicion que pidio el usuario.
  const cpuBudget = Math.max(1, Math.floor(logicalCpus * BALANCED_SHARE));
  return {
    profile,
    logicalCpus,
    cpuBudget,
    encoderThreads: distributeThreads(cpuBudget, encoderCount),
    // Los filtros también pueden crear pools propios. Un hilo evita que el
    // escalado multiplique silenciosamente el presupuesto de los encoders.
    // Con tarjeta de video no hay encoders de software con los que competir,
    // asi que el escalado puede usar el presupuesto completo sin pasarse del
    // 40 %: ese unico hilo era puro desperdicio.
    filterThreads: accelerated ? cpuBudget : 1,
    lowPriority: true,
    accelerated
  };
}

function planForConversion(encoderCount: number, accelerated = false): ResourcePlan {
  return buildResourcePlan(currentProfile(), encoderCount, logicalCpuCount(), accelerated);
}

module.exports = {
  PREFERENCE_KEY,
  TURBO_RESET_KEY,
  applyTurboReset,
  BALANCED_SHARE,
  TURBO_GPU_SHARE,
  normalizeProfile,
  currentProfile,
  logicalCpuCount,
  distributeThreads,
  buildResourcePlan,
  planForConversion
};
