'use strict';

const os = require('os');
const preferencesRepo = require('../../../core/db/preferences.repo');

export type ConversionProfile = 'turbo3' | 'turbo' | 'balanced';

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
// La marca de la 1.0.9 era `...turboReset`; esta es nueva para que los equipos
// que ya la tenian pasen una vez mas, ahora a Turbo (3 a la vez).
const TURBO_RESET_KEY = 'conversion.resourceProfile.turbo3Reset';
const DEFAULT_PROFILE: ConversionProfile = 'turbo3';
const BALANCED_SHARE = 0.40;

/**
 * Hilos de Turbo (3 a la vez) respecto de los nucleos logicos. Cada conversion
 * arranca con algo mas que el equipo entero y el sistema reparte entre las
 * activas: cuando una termina, las otras se aceleran solas sin recalcular nada.
 */
const TURBO_PLUS_SHARE = 1.25;

/** Conversiones simultaneas por perfil. Equilibrado sigue de una en una. */
const PARALLEL_CONVERSIONS: Record<ConversionProfile, number> = { turbo3: 3, turbo: 1, balanced: 1 };

// Con tarjeta de video el cuello de botella no es codificar sino alimentarla:
// leer, decodificar y entregar frames. El 60 % alcanza de sobra para eso y
// deja el resto del equipo libre, que es lo que pidio el usuario cuando
// eligio turbo ("el cpu no es necesario que ocupe todo su capacidad").
const TURBO_GPU_SHARE = 0.60;

/**
 * Turbo (3 a la vez) es el valor por defecto.
 *
 * Quien haya elegido Turbo (1 a la vez) o Equilibrado conserva su eleccion: la
 * preferencia guardada manda. Cualquier otro valor cae en el predeterminado.
 */
function normalizeProfile(value: unknown): ConversionProfile {
  if (value === 'balanced' || value === 'turbo') return value;
  return DEFAULT_PROFILE;
}

function currentProfile(): ConversionProfile {
  try {
    return normalizeProfile(preferencesRepo.get(PREFERENCE_KEY, DEFAULT_PROFILE));
  } catch {
    return DEFAULT_PROFILE;
  }
}

/** Cuantas conversiones pueden correr a la vez con este perfil. */
function maxConcurrent(profile: ConversionProfile): number {
  return PARALLEL_CONVERSIONS[profile] ?? 1;
}

/** Limite vigente: se lee en cada turno, asi un cambio de perfil aplica ya. */
function concurrencyLimit(): number {
  return maxConcurrent(currentProfile());
}

/**
 * Pasa a Turbo (3 a la vez) UNA sola vez, al estrenar esta version.
 *
 * Sin esto, quien ya tenia Turbo o Equilibrado guardado nunca veria convertir
 * varios videos a la vez. La marca garantiza que quien vuelva a elegir otro
 * perfil despues conserve su eleccion: esto no se repite en esa instalacion.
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
    if (previous !== DEFAULT_PROFILE) preferencesRepo.set(PREFERENCE_KEY, DEFAULT_PROFILE);
    preferencesRepo.set(TURBO_RESET_KEY, true);
    return { applied: previous !== null && previous !== DEFAULT_PROFILE, previous };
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

  if (profile === 'turbo3' || profile === 'turbo') {
    if (!accelerated && profile === 'turbo3') {
      // Turbo+: cada conversion pide un 25 % mas de hilos que nucleos y el
      // sistema reparte entre las que esten activas. Sin limite por encoder,
      // tres FFmpeg en automatico multiplicaban los hilos hasta ahogar al
      // equipo; con el reparto fijo, el total queda acotado y predecible.
      const cpuBudget = Math.max(1, Math.ceil(logicalCpus * TURBO_PLUS_SHARE));
      return {
        profile,
        logicalCpus,
        cpuBudget,
        encoderThreads: distributeThreads(cpuBudget, encoderCount),
        filterThreads: null,
        lowPriority: false,
        accelerated
      };
    }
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
  DEFAULT_PROFILE,
  applyTurboReset,
  BALANCED_SHARE,
  TURBO_GPU_SHARE,
  TURBO_PLUS_SHARE,
  maxConcurrent,
  concurrencyLimit,
  normalizeProfile,
  currentProfile,
  logicalCpuCount,
  distributeThreads,
  buildResourcePlan,
  planForConversion
};
