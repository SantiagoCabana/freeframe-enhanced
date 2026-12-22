'use strict';

const { spawn } = require('child_process');

/**
 * Saca a un proceso del "modo de eficiencia" de Windows.
 *
 * Desde Windows 10 (1709) el sistema reparte calidad de servicio segun lo que
 * el usuario esta viendo: ventana en primer plano = alta, ventana visible =
 * media, ventana minimizada u oculta = baja (EcoQoS). En baja, el proceso y
 * SUS DESCENDIENTES corren a menos frecuencia y, en equipos hibridos (Intel
 * 12a generacion en adelante), se mueven a los nucleos de eficiencia. FFmpeg
 * es hijo de la aplicacion, asi que al minimizar heredaba el castigo: la misma
 * conversion tardaba mucho mas y parecia detenida.
 *
 * `SetProcessInformation(ProcessPowerThrottling)` con la mascara de control
 * encendida y el estado en cero declara el proceso como "alta calidad de
 * servicio" y lo deja fuera de ese reparto, mire el usuario lo que mire.
 *
 * Se invoca por PowerShell con `-EncodedCommand`, el mismo camino que ya se
 * usaba para ajustar la prioridad: no hace falta compilar un modulo nativo ni
 * pedir permisos de administrador (basta con ser dueno del proceso). Si algo
 * falla, el trabajo continua: se pierde la mejora, nunca la conversion.
 */

const IS_WINDOWS = process.platform === 'win32';

/** ProcessPowerThrottling (PROCESS_INFORMATION_CLASS). */
const PROCESS_POWER_THROTTLING = 4;
/** PROCESS_POWER_THROTTLING_EXECUTION_SPEED: la frecuencia y los nucleos. */
const EXECUTION_SPEED = 0x1;
/** PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION: Windows 11 la ignora si no te ve. */
const IGNORE_TIMER_RESOLUTION = 0x4;

/**
 * Script que marca el proceso `pid` como alta calidad de servicio.
 *
 * Se mantiene en una funcion para poder revisarlo en las pruebas sin tener que
 * ejecutar PowerShell.
 */
function buildScript(pid: number): string {
  return [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class FreeFrameQos {',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct State { public uint Version; public uint ControlMask; public uint StateMask; }',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  [return: MarshalAs(UnmanagedType.Bool)]',
    '  public static extern bool SetProcessInformation(IntPtr process, int infoClass, ref State info, uint size);',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  [return: MarshalAs(UnmanagedType.Bool)]',
    '  public static extern bool CloseHandle(IntPtr handle);',
    '  public static bool Boost(uint pid, uint controlMask) {',
    '    IntPtr process = OpenProcess(0x0200 | 0x1000, false, pid);',
    '    if (process == IntPtr.Zero) return false;',
    '    State state = new State();',
    '    state.Version = 1;',
    '    state.ControlMask = controlMask;',
    '    state.StateMask = 0;',
    '    bool ok = SetProcessInformation(process, ' + PROCESS_POWER_THROTTLING + ', ref state, (uint)Marshal.SizeOf(state));',
    '    CloseHandle(process);',
    '    return ok;',
    '  }',
    '}',
    '"@',
    `[void][FreeFrameQos]::Boost(${pid}, ${EXECUTION_SPEED | IGNORE_TIMER_RESOLUTION})`
  ].join('\n');
}

/**
 * Pide alta calidad de servicio para `pid`.
 *
 * Devuelve true solo si se lanzo el ajuste. Fuera de Windows no hay nada que
 * corregir: Linux y macOS no degradan por visibilidad de ventana.
 */
function requestHighQos(pid: number | null | undefined): boolean {
  if (!IS_WINDOWS || !pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    // -EncodedCommand evita cualquier problema de comillas al pasar el script.
    const encoded = Buffer.from(buildScript(pid), 'utf16le').toString('base64');
    const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: 'ignore'
    });
    // No se espera el resultado: el trabajo ya arranco y esto solo lo acelera.
    helper.unref();
    return true;
  } catch {
    // Windows sin PowerShell o proceso ya terminado.
    return false;
  }
}

/** Saca de EcoQoS al propio proceso principal (hashes, red y subidas). */
function requestHighQosForSelf(): boolean {
  return requestHighQos(process.pid);
}

/* ─── Mantener el equipo despierto ───────────────────────────────────────── */

/** ES_CONTINUOUS: el estado se mantiene hasta que se cambie. */
const ES_CONTINUOUS = 0x80000000;
/** ES_SYSTEM_REQUIRED: el equipo no se suspende por inactividad. */
const ES_SYSTEM_REQUIRED = 0x00000001;

/**
 * Script que declara "no suspendas el equipo" y se queda vivo.
 *
 * `SetThreadExecutionState` pertenece al hilo que la llama, asi que el proceso
 * tiene que seguir existiendo para que la peticion siga en pie: por eso espera
 * en su entrada estandar hasta que se le cierra.
 */
function buildAwakeScript(): string {
  return [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class FreeFrameAwake {',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  public static extern uint SetThreadExecutionState(uint flags);',
    '}',
    '"@',
    `[void][FreeFrameAwake]::SetThreadExecutionState(${ES_CONTINUOUS} -bor ${ES_SYSTEM_REQUIRED})`,
    '[void][System.Console]::In.ReadToEnd()'
  ].join('\n');
}

/**
 * Pide que Windows no suspenda el equipo mientras haya trabajo.
 *
 * El bloqueo de Electron (`prevent-app-suspension`) se traduce en Windows a
 * "necesito ejecutarme", que en los equipos antiguos implicaba tambien "no te
 * duermas". En los portatiles modernos (Modern Standby) ya no lo implica: el
 * equipo entra en reposo igual y la conversion queda a medias, que es
 * justamente lo que describian los usuarios. Esta peticion cubre ese hueco.
 *
 * Devuelve el proceso que sostiene la peticion, o null si no hace falta o no
 * se pudo. Cerrar el proceso la retira.
 */
function holdSystemAwake(): { kill: () => void } | null {
  if (!IS_WINDOWS) return null;
  try {
    const encoded = Buffer.from(buildAwakeScript(), 'utf16le').toString('base64');
    const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore']
    });
    helper.unref();
    return helper;
  } catch {
    // Sin esto el trabajo sigue: solo se pierde la garantia de no suspension.
    return null;
  }
}

/** Retira la peticion de "no suspender". Tolera que ya no exista. */
function releaseSystemAwake(handle: { kill: () => void } | null | undefined): void {
  if (!handle) return;
  try {
    handle.kill();
  } catch {
    // El proceso ya termino por su cuenta.
  }
}

module.exports = {
  requestHighQos,
  requestHighQosForSelf,
  holdSystemAwake,
  releaseSystemAwake,
  buildScript,
  buildAwakeScript,
  IS_WINDOWS
};
